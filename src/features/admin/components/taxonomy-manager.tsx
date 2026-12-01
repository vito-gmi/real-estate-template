'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { createFeature, deleteFeature, updateFeature } from '../taxonomy-actions';

type FeatureRow = {
  id: string;
  key: string;
  category: string;
  nameBg: string;
  nameEn: string;
  icon: string | null;
  sortOrder: number;
  isFilterable: boolean;
};

export function FeaturesManager({
  features,
  canDelete,
}: {
  features: readonly FeatureRow[];
  canDelete: boolean;
}) {
  const t = useTranslations('admin');
  const router = useRouter();
  const [editing, setEditing] = useState<string | 'new' | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-ink">{t('taxonomy.features')}</h2>
        <Button size="sm" onClick={() => setEditing('new')}>
          {t('taxonomy.addFeature')}
        </Button>
      </div>

      {editing === 'new' ? (
        <FeatureForm
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      ) : null}

      <ul className="divide-y divide-line rounded-card border border-line bg-surface">
        {features.map((feature) => (
          <li key={feature.id} className="p-4">
            {editing === feature.id ? (
              <FeatureForm
                initial={feature}
                onCancel={() => setEditing(null)}
                onSaved={() => {
                  setEditing(null);
                  router.refresh();
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">
                    {feature.nameEn}{' '}
                    <span className="font-normal text-ink-muted">/ {feature.nameBg}</span>
                  </p>
                  <p className="text-xs text-ink-subtle">
                    {feature.key} · {feature.category}
                  </p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setEditing(feature.id)}>
                  {t('edit')}
                </Button>
                {canDelete ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!window.confirm(t('confirmDelete'))) return;
                      await deleteFeature({ id: feature.id });
                      router.refresh();
                    }}
                  >
                    {t('delete')}
                  </Button>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FeatureForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial?: FeatureRow;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('admin');
  const [pending, setPending] = useState(false);

  async function submit(form: FormData) {
    setPending(true);
    const payload = {
      key: String(form.get('key') ?? ''),
      category: String(form.get('category') || 'general'),
      nameBg: String(form.get('nameBg') ?? ''),
      nameEn: String(form.get('nameEn') ?? ''),
      icon: String(form.get('icon') || '') || undefined,
      sortOrder: Number(form.get('sortOrder') || 0),
      isFilterable: form.get('isFilterable') === 'on',
    };
    if (initial) await updateFeature({ id: initial.id, ...payload });
    else await createFeature(payload);
    setPending(false);
    onSaved();
  }

  return (
    <form action={submit} className="grid gap-3 sm:grid-cols-2">
      <Field label={t('taxonomy.key')} htmlFor="key" required>
        <Input id="key" name="key" defaultValue={initial?.key} required />
      </Field>
      <Field label={t('taxonomy.category')} htmlFor="category">
        <Input id="category" name="category" defaultValue={initial?.category ?? 'general'} />
      </Field>
      <Field label={t('taxonomy.nameBg')} htmlFor="nameBg" required>
        <Input id="nameBg" name="nameBg" defaultValue={initial?.nameBg} required />
      </Field>
      <Field label={t('taxonomy.nameEn')} htmlFor="nameEn" required>
        <Input id="nameEn" name="nameEn" defaultValue={initial?.nameEn} required />
      </Field>
      <label className="flex items-center gap-2 text-sm text-ink sm:col-span-2">
        <input
          type="checkbox"
          name="isFilterable"
          defaultChecked={initial?.isFilterable ?? true}
          className="size-4 rounded border-line-strong"
        />
        {t('taxonomy.filterable')}
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={pending}>
          {t('save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
