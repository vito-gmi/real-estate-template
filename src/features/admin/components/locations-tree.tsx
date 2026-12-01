'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { MapFocus } from '@/features/locations/options';
import { focusZoom } from '@/features/locations/rules';
import type { Locale } from '@/i18n/routing';
import type { LocationLevel } from '@/lib/domain/enums';
import { cn, slugify } from '@/lib/utils';
import {
  createLocation,
  deleteLocation,
  importBulgarianTowns,
  setLocationActive,
  updateLocation,
} from '../taxonomy-actions';
import { MapPicker } from './map-picker';

/**
 * Locations, as a tree: province → town or village → district.
 *
 * Built for "add Sandanski" taking ten seconds: search finds a place in any
 * language (hidden ones included), "+ Town" / "+ District" open a form with
 * the level and parent already decided, and a switch shows or hides a place
 * without deleting it. Imported towns start hidden, so the default view shows
 * only what the agency actually uses.
 */

export type LocationRow = {
  readonly id: string;
  readonly parentId: string | null;
  readonly level: LocationLevel;
  readonly nameBg: string;
  readonly nameEn: string;
  readonly slugBg: string;
  readonly slugEn: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly isActive: boolean;
  readonly listingCount: number;
};

type Editing =
  | { readonly mode: 'edit'; readonly id: string }
  | { readonly mode: 'create'; readonly level: LocationLevel; readonly parentId: string | null };

const normalise = (value: string) =>
  value.toLocaleLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function LocationsTree({
  locations,
  canDelete,
  canImport,
  importPending,
  importAsOf,
}: {
  locations: readonly LocationRow[];
  canDelete: boolean;
  canImport: boolean;
  importPending: number;
  importAsOf: string | null;
}) {
  const t = useTranslations('admin.taxonomy');
  const tAdmin = useTranslations('admin');
  const tRoot = useTranslations();
  const locale = useLocale() as Locale;
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  const nameOf = (row: LocationRow) => (locale === 'bg' ? row.nameBg : row.nameEn);
  const otherNameOf = (row: LocationRow) => (locale === 'bg' ? row.nameEn : row.nameBg);
  const translateKey = (key: string | undefined) =>
    key && tRoot.has(key) ? tRoot(key) : tRoot('errors.unexpected');

  // --- Indexes ---------------------------------------------------------------
  const { byId, children, roots } = useMemo(() => {
    const byIdMap = new Map(locations.map((row) => [row.id, row]));
    const childMap = new Map<string, LocationRow[]>();
    const rootList: LocationRow[] = [];
    for (const row of locations) {
      if (row.level === 'country') continue;
      const parent = row.parentId ? byIdMap.get(row.parentId) : undefined;
      if (!parent || parent.level === 'country') {
        rootList.push(row);
        continue;
      }
      const list = childMap.get(parent.id) ?? [];
      list.push(row);
      childMap.set(parent.id, list);
    }
    const collator = new Intl.Collator(locale);
    const byName = (a: LocationRow, b: LocationRow) =>
      collator.compare(locale === 'bg' ? a.nameBg : a.nameEn, locale === 'bg' ? b.nameBg : b.nameEn);
    rootList.sort(byName);
    for (const list of childMap.values()) list.sort(byName);
    return { byId: byIdMap, children: childMap, roots: rootList };
  }, [locations, locale]);

  const hiddenCount = locations.filter((row) => !row.isActive && row.level !== 'country').length;
  const countryId = locations.find((row) => row.level === 'country')?.id ?? null;

  // --- Search: matches plus their ancestors, everything expanded ---------------
  const search = normalise(query.trim());
  const matches = useMemo(() => {
    if (!search) return null;
    const visible = new Set<string>();
    for (const row of locations) {
      const hit = [row.nameBg, row.nameEn, row.slugEn].some((value) => normalise(value).includes(search));
      if (!hit) continue;
      let current: LocationRow | undefined = row;
      while (current) {
        visible.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
    }
    return visible;
  }, [search, locations, byId]);

  const [expanded, setExpanded] = useState<Set<string>>(
    () =>
      new Set(
        locations
          .filter((row) => row.level === 'city' && row.isActive && row.parentId)
          .map((row) => row.parentId!),
      ),
  );
  const isOpen = (id: string) => (matches ? matches.has(id) : expanded.has(id));
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const isVisible = (row: LocationRow) =>
    matches ? matches.has(row.id) : showHidden || row.isActive || row.level === 'region';

  // --- Actions -----------------------------------------------------------------
  async function run(id: string, action: () => Promise<{ data?: unknown } | undefined | null>) {
    setBusyId(id);
    setMessage(null);
    const result = (await action().catch(() => null)) as
      | { data?: { ok: true } | { ok: false; error: { messageKey: string } } }
      | null;
    setBusyId(null);
    if (result?.data?.ok) {
      router.refresh();
      return true;
    }
    const failure = result?.data && !result.data.ok ? result.data.error.messageKey : undefined;
    setMessage({ tone: 'error', text: translateKey(failure) });
    return false;
  }

  async function runImport() {
    if (!window.confirm(t('importConfirm', { count: importPending }))) return;
    setBusyId('import');
    setMessage(null);
    const result = await importBulgarianTowns({}).catch(() => null);
    setBusyId(null);
    if (result?.data?.ok) {
      setMessage({
        tone: 'success',
        text: t('importDone', {
          created: result.data.data.townsToCreate,
          linked: result.data.data.townsToLink,
        }),
      });
      router.refresh();
    } else {
      setMessage({ tone: 'error', text: translateKey(undefined) });
    }
  }

  function focusFor(row: LocationRow | undefined): MapFocus | null {
    let current = row;
    while (current) {
      if (current.lat !== null && current.lng !== null) {
        return { lat: current.lat, lng: current.lng, zoom: focusZoom[current.level] };
      }
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return null;
  }

  const editor = (key: string) => {
    if (!editing) return null;
    const matchesKey =
      (editing.mode === 'edit' && editing.id === key) ||
      (editing.mode === 'create' && (editing.parentId ?? 'root') === key);
    if (!matchesKey) return null;
    const row = editing.mode === 'edit' ? byId.get(editing.id) : undefined;
    const parent =
      editing.mode === 'create'
        ? editing.parentId
          ? byId.get(editing.parentId)
          : undefined
        : row?.parentId
          ? byId.get(row.parentId)
          : undefined;
    return (
      <LocationEditor
        key={editing.mode === 'edit' ? editing.id : `new-${key}`}
        row={row}
        level={editing.mode === 'edit' ? row!.level : editing.level}
        parentId={editing.mode === 'create' ? editing.parentId : (row?.parentId ?? null)}
        parentName={parent ? nameOf(parent) : null}
        focus={focusFor(row ?? parent)}
        onDone={(saved) => {
          setEditing(null);
          if (saved) router.refresh();
        }}
      />
    );
  };

  // --- Rendering -----------------------------------------------------------------
  function renderRow(row: LocationRow, depth: number) {
    if (!isVisible(row)) return null;
    const kids = children.get(row.id) ?? [];
    const visibleKids = kids.filter(isVisible);
    const open = isOpen(row.id);
    const canHaveChildren = row.level === 'region' || row.level === 'city';
    const busy = busyId === row.id;
    const rowEditor = editor(row.id);

    return (
      <li key={row.id}>
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pr-3',
            depth === 0 ? 'pl-3' : depth === 1 ? 'pl-9' : 'pl-16',
            !row.isActive && 'text-ink-muted',
          )}
        >
          {canHaveChildren ? (
            <button
              type="button"
              onClick={() => toggle(row.id)}
              disabled={Boolean(matches)}
              aria-expanded={open}
              aria-label={t('toggle', { name: nameOf(row) })}
              className="grid size-7 shrink-0 place-items-center rounded text-ink-subtle hover:bg-surface-muted disabled:opacity-40"
            >
              <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
            </button>
          ) : (
            <span className="size-7 shrink-0" aria-hidden="true" />
          )}

          <div className="min-w-0 flex-1">
            <p className={cn('truncate', row.level === 'region' ? 'font-semibold text-ink' : 'font-medium')}>
              {nameOf(row)}{' '}
              <span className="font-normal text-ink-subtle">· {otherNameOf(row)}</span>
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-subtle">
              <span className="font-mono">/{row.slugEn}</span>
              {row.level === 'region' ? (
                <span>
                  {t('townsSummary', {
                    shown: kids.filter((kid) => kid.isActive).length,
                    total: kids.length,
                  })}
                </span>
              ) : null}
              {row.level === 'city' && kids.length > 0 ? (
                <span>{t('districtCount', { count: kids.length })}</span>
              ) : null}
              {row.listingCount > 0 ? <span>{t('listingCount', { count: row.listingCount })}</span> : null}
              {row.lat === null && row.level !== 'region' ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="size-3" aria-hidden="true" />
                  {t('noPin')}
                </span>
              ) : null}
            </p>
          </div>

          {!row.isActive ? <Badge tone="neutral">{t('hidden')}</Badge> : null}

          <div className="flex flex-wrap items-center gap-1">
            {row.level !== 'region' ? (
              <label className="mr-1 flex items-center gap-2 text-xs text-ink-muted">
                <Switch
                  checked={row.isActive}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    void run(row.id, () => setLocationActive({ id: row.id, isActive: checked }))
                  }
                  aria-label={t('shownOnSite', { name: nameOf(row) })}
                />
                <span className="hidden sm:inline">{row.isActive ? t('shown') : t('hidden')}</span>
              </label>
            ) : null}
            {canHaveChildren ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditing({ mode: 'create', level: row.level === 'region' ? 'city' : 'district', parentId: row.id });
                  if (!open && !matches) toggle(row.id);
                }}
              >
                <Plus />
                {row.level === 'region' ? t('addTown') : t('addDistrict')}
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setEditing({ mode: 'edit', id: row.id })}
              aria-label={`${tAdmin('edit')}: ${nameOf(row)}`}
              title={tAdmin('edit')}
            >
              <Pencil />
            </Button>
            {canDelete ? (
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                className="hover:bg-danger-soft hover:text-danger"
                onClick={() => {
                  if (window.confirm(t('deleteConfirm', { name: nameOf(row) }))) {
                    void run(row.id, () => deleteLocation({ id: row.id }));
                  }
                }}
                aria-label={`${tAdmin('delete')}: ${nameOf(row)}`}
                title={tAdmin('delete')}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
              </Button>
            ) : null}
          </div>
        </div>

        {rowEditor ? <div className={cn('pb-4 pr-3', depth === 0 ? 'pl-12' : 'pl-20')}>{rowEditor}</div> : null}

        {canHaveChildren && open && visibleKids.length > 0 ? (
          <ul className="border-l border-line" style={{ marginLeft: depth === 0 ? '1.6rem' : '3.1rem' }}>
            {visibleKids.map((kid) => renderRow(kid, depth + 1))}
          </ul>
        ) : null}
      </li>
    );
  }

  const visibleRoots = roots.filter(isVisible);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t('locations')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">{t('locationsHelp')}</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setEditing({ mode: 'create', level: 'region', parentId: countryId })}>
          <Plus />
          {t('addRegion')}
        </Button>
      </div>

      {canImport && importPending > 0 ? (
        <div className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-brand-soft p-4">
          <Download className="size-5 shrink-0 text-brand" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium text-ink">{t('importTitle')}</p>
            <p className="mt-0.5 text-ink-muted">{t('importText', { count: importPending })}</p>
            {importAsOf ? <p className="mt-0.5 text-xs text-ink-subtle">{t('importSource', { date: importAsOf })}</p> : null}
          </div>
          <Button size="sm" disabled={busyId === 'import'} onClick={() => void runImport()}>
            {busyId === 'import' ? <Loader2 className="animate-spin" /> : <Download />}
            {t('importButton')}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-subtle" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
            className="pl-9"
          />
        </div>
        {hiddenCount > 0 ? (
          <label className="flex items-center gap-2 text-sm text-ink-muted">
            <Switch checked={showHidden} onCheckedChange={setShowHidden} disabled={Boolean(matches)} />
            {t('showHidden', { count: hiddenCount })}
          </label>
        ) : null}
      </div>

      {message ? (
        <p
          role={message.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-start justify-between gap-3 rounded-control px-3 py-2 text-sm',
            message.tone === 'error' ? 'bg-danger-soft text-danger' : 'bg-success-soft text-success',
          )}
        >
          {message.text}
          <button type="button" onClick={() => setMessage(null)} aria-label={tRoot('common.close')}>
            <X className="size-4" />
          </button>
        </p>
      ) : null}

      {editing?.mode === 'create' && editing.level === 'region' ? (
        <div className="rounded-card border border-line bg-surface p-4">{editor(editing.parentId ?? 'root')}</div>
      ) : null}

      {visibleRoots.length === 0 ? (
        <p className="rounded-card border border-dashed border-line-strong bg-surface p-8 text-center text-sm text-ink-muted">
          {matches ? t('noResults', { query: query.trim() }) : t('empty')}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {visibleRoots.map((row) => renderRow(row, 0))}
        </ul>
      )}
    </div>
  );
}

function LocationEditor({
  row,
  level,
  parentId,
  parentName,
  focus,
  onDone,
}: {
  row?: LocationRow;
  level: LocationLevel;
  parentId: string | null;
  parentName: string | null;
  focus: MapFocus | null;
  onDone: (saved: boolean) => void;
}) {
  const t = useTranslations('admin.taxonomy');
  const tAdmin = useTranslations('admin');
  const tRoot = useTranslations();
  const [nameBg, setNameBg] = useState(row?.nameBg ?? '');
  const [nameEn, setNameEn] = useState(row?.nameEn ?? '');
  const [slugBg, setSlugBg] = useState(row?.slugBg ?? '');
  const [slugEn, setSlugEn] = useState(row?.slugEn ?? '');
  const [lat, setLat] = useState<number | undefined>(row?.lat ?? undefined);
  const [lng, setLng] = useState<number | undefined>(row?.lng ?? undefined);
  const [isActive, setIsActive] = useState(row?.isActive ?? true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const title = row
    ? t('editTitle', { name: row.nameBg })
    : level === 'region'
      ? t('newRegion')
      : level === 'city'
        ? t('newTown', { parent: parentName ?? '' })
        : t('newDistrict', { parent: parentName ?? '' });

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const common = {
      nameBg: nameBg.trim(),
      nameEn: nameEn.trim(),
      slugBg: slugBg.trim() || undefined,
      slugEn: slugEn.trim() || undefined,
      lat: lat ?? null,
      lng: lng ?? null,
      isActive,
    };
    const result = row
      ? await updateLocation({ id: row.id, ...common }).catch(() => null)
      : await createLocation({ ...common, level, parentId }).catch(() => null);
    setPending(false);
    if (result?.data?.ok) {
      onDone(true);
      return;
    }
    const key = result?.data && !result.data.ok ? result.data.error.messageKey : undefined;
    setError(key && tRoot.has(key) ? tRoot(key) : result?.validationErrors ? tRoot('errors.validation') : tRoot('errors.unexpected'));
  }

  const autoSlugBg = slugify(nameBg);
  const autoSlugEn = slugify(nameEn);

  return (
    <form onSubmit={save} className="space-y-4 rounded-card border border-brand/30 bg-surface-muted p-4">
      <h3 className="font-semibold text-ink">{title}</h3>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('nameBg')} htmlFor={`loc-name-bg-${row?.id ?? 'new'}`} required>
          <Input
            id={`loc-name-bg-${row?.id ?? 'new'}`}
            value={nameBg}
            onChange={(event) => setNameBg(event.target.value)}
            required
            minLength={2}
            maxLength={80}
            autoFocus
          />
        </Field>
        <Field label={t('nameEn')} htmlFor={`loc-name-en-${row?.id ?? 'new'}`} required>
          <Input
            id={`loc-name-en-${row?.id ?? 'new'}`}
            value={nameEn}
            onChange={(event) => setNameEn(event.target.value)}
            required
            minLength={2}
            maxLength={80}
          />
        </Field>
        <Field label={t('slugBg')} htmlFor={`loc-slug-bg-${row?.id ?? 'new'}`} hint={row ? t('slugEditHint') : t('slugHint')}>
          <Input
            id={`loc-slug-bg-${row?.id ?? 'new'}`}
            value={slugBg}
            onChange={(event) => setSlugBg(event.target.value)}
            placeholder={autoSlugBg}
            className="font-mono"
          />
        </Field>
        <Field label={t('slugEn')} htmlFor={`loc-slug-en-${row?.id ?? 'new'}`}>
          <Input
            id={`loc-slug-en-${row?.id ?? 'new'}`}
            value={slugEn}
            onChange={(event) => setSlugEn(event.target.value)}
            placeholder={autoSlugEn}
            className="font-mono"
          />
        </Field>
      </div>

      {level !== 'region' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>{t('pin')}</Label>
            {lat !== undefined ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLat(undefined);
                  setLng(undefined);
                }}
              >
                <X />
                {t('removePin')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-ink-subtle">{t('pinHint')}</p>
          <MapPicker
            lat={lat}
            lng={lng}
            focus={focus}
            onChange={(position) => {
              setLat(position.lat);
              setLng(position.lng);
            }}
          />
          {lat !== undefined && lng !== undefined ? (
            <p className="font-mono text-xs text-ink-subtle">
              {lat.toFixed(5)}, {lng.toFixed(5)}
            </p>
          ) : null}
        </div>
      ) : null}

      <label className="flex items-center gap-3 text-sm text-ink">
        <Switch checked={isActive} onCheckedChange={setIsActive} />
        <span className="inline-flex items-center gap-1.5">
          {isActive ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
          {isActive ? t('shownHint') : t('hiddenHint')}
        </span>
      </label>

      {error ? (
        <p role="alert" className="rounded-control bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          {tAdmin('save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onDone(false)}>
          {tAdmin('cancel')}
        </Button>
      </div>
    </form>
  );
}
