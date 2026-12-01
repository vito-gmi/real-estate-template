import 'server-only';

import { and, asc, count, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { isValidParent } from '@/features/locations/rules';
import type { ExistingLocation, ImportPlan, ImportSummary } from '@/features/locations/town-import';
import { summarise } from '@/features/locations/town-import';
import type { LocationLevel } from '@/lib/domain/enums';
import { slugify } from '@/lib/utils';
import { db } from '@/server/db/client';
import { features, listings, locations } from '@/server/db/schema';

/**
 * Admin taxonomy writes.
 *
 * Locations and features are edited rarely and read on every public page, so
 * every mutation here is expected to be followed by `revalidateTaxonomyCaches`.
 */

export type AdminLocationRow = {
  readonly id: string;
  readonly parentId: string | null;
  readonly level: LocationLevel;
  readonly nameBg: string;
  readonly nameEn: string;
  readonly slugBg: string;
  readonly slugEn: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly ekatte: string | null;
  /** Listings filed here or anywhere below. */
  readonly listingCount: number;
};

export async function listLocationsAdmin(): Promise<AdminLocationRow[]> {
  const [rows, byLocation, byCity, byRegion] = await Promise.all([
    db
      .select({
        id: locations.id,
        parentId: locations.parentId,
        level: locations.level,
        nameBg: locations.nameBg,
        nameEn: locations.nameEn,
        slugBg: locations.slugBg,
        slugEn: locations.slugEn,
        lat: locations.lat,
        lng: locations.lng,
        sortOrder: locations.sortOrder,
        isActive: locations.isActive,
        ekatte: locations.ekatte,
      })
      .from(locations)
      .orderBy(asc(locations.level), asc(locations.sortOrder), asc(locations.nameBg)),
    db.select({ id: listings.locationId, total: count() }).from(listings).groupBy(listings.locationId),
    db.select({ id: listings.cityId, total: count() }).from(listings).groupBy(listings.cityId),
    db.select({ id: listings.regionId, total: count() }).from(listings).groupBy(listings.regionId),
  ]);

  const toMap = (list: { id: string | null; total: number }[]) =>
    new Map(list.filter((row) => row.id).map((row) => [row.id!, Number(row.total)]));
  const counts: Record<LocationLevel, Map<string, number>> = {
    country: new Map(),
    region: toMap(byRegion),
    city: toMap(byCity),
    district: toMap(byLocation),
  };

  return rows.map((row) => ({ ...row, listingCount: counts[row.level].get(row.id) ?? 0 }));
}

export type LocationWriteError = 'duplicate' | 'slugTaken' | 'parent' | 'notFound';
export type LocationWriteResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: LocationWriteError };

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
  return code === '23505';
}

/**
 * Town slugs stand alone in public URLs (`/for-sale/sandanski`), so they must
 * be unique across the whole country, not only within their province.
 */
async function citySlugTaken(slugBg: string, slugEn: string, exceptId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        eq(locations.level, 'city'),
        or(eq(locations.slugBg, slugBg), eq(locations.slugEn, slugEn)),
        exceptId ? ne(locations.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function createLocation(values: {
  parentId: string | null;
  level: LocationLevel;
  nameBg: string;
  nameEn: string;
  slugBg?: string;
  slugEn?: string;
  lat?: number | null;
  lng?: number | null;
  sortOrder?: number;
  isActive?: boolean;
}): Promise<LocationWriteResult> {
  const parent = values.parentId
    ? (
        await db
          .select({ level: locations.level })
          .from(locations)
          .where(eq(locations.id, values.parentId))
          .limit(1)
      )[0]
    : null;
  if (values.parentId && !parent) return { ok: false, error: 'notFound' };
  if (!isValidParent(values.level, parent?.level ?? null)) return { ok: false, error: 'parent' };

  const slugBg = slugify(values.slugBg || values.nameBg);
  const slugEn = slugify(values.slugEn || values.nameEn);
  if (values.level === 'city' && (await citySlugTaken(slugBg, slugEn))) {
    return { ok: false, error: 'slugTaken' };
  }

  try {
    const [row] = await db
      .insert(locations)
      .values({
        parentId: values.parentId,
        level: values.level,
        nameBg: values.nameBg,
        nameEn: values.nameEn,
        slugBg,
        slugEn,
        lat: values.lat ?? null,
        lng: values.lng ?? null,
        sortOrder: values.sortOrder ?? 0,
        isActive: values.isActive ?? true,
      })
      .returning({ id: locations.id });
    return { ok: true, id: row!.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: 'duplicate' };
    throw error;
  }
}

/**
 * Renames, re-slugs, moves the pin or shows/hides a place. Its level and
 * parent never change here: listings copy their town and province ids when
 * saved, so moving a place would leave them pointing at the old ones.
 *
 * `lat`/`lng`: `undefined` keeps the stored value, `null` clears it.
 */
export async function updateLocation(
  id: string,
  values: {
    nameBg: string;
    nameEn: string;
    slugBg?: string;
    slugEn?: string;
    lat?: number | null;
    lng?: number | null;
    sortOrder?: number;
    isActive?: boolean;
  },
): Promise<LocationWriteResult> {
  const [current] = await db
    .select({ level: locations.level })
    .from(locations)
    .where(eq(locations.id, id))
    .limit(1);
  if (!current) return { ok: false, error: 'notFound' };

  const slugBg = slugify(values.slugBg || values.nameBg);
  const slugEn = slugify(values.slugEn || values.nameEn);
  if (current.level === 'city' && (await citySlugTaken(slugBg, slugEn, id))) {
    return { ok: false, error: 'slugTaken' };
  }

  try {
    await db
      .update(locations)
      .set({
        nameBg: values.nameBg,
        nameEn: values.nameEn,
        slugBg,
        slugEn,
        ...(values.lat !== undefined ? { lat: values.lat } : {}),
        ...(values.lng !== undefined ? { lng: values.lng } : {}),
        ...(values.sortOrder !== undefined ? { sortOrder: values.sortOrder } : {}),
        ...(values.isActive !== undefined ? { isActive: values.isActive } : {}),
        updatedAt: new Date(),
      })
      .where(eq(locations.id, id));
    return { ok: true, id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: 'duplicate' };
    throw error;
  }
}

export async function setLocationActive(id: string, isActive: boolean): Promise<boolean> {
  const rows = await db
    .update(locations)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(locations.id, id))
    .returning({ id: locations.id });
  return rows.length > 0;
}

export async function deleteLocation(id: string): Promise<'ok' | 'in_use'> {
  const [children] = await db
    .select({ total: count() })
    .from(locations)
    .where(eq(locations.parentId, id));
  const [used] = await db
    .select({ total: count() })
    .from(listings)
    .where(
      sql`${listings.locationId} = ${id}::uuid or ${listings.cityId} = ${id}::uuid or ${listings.regionId} = ${id}::uuid`,
    );

  if (Number(children?.total ?? 0) > 0 || Number(used?.total ?? 0) > 0) return 'in_use';

  await db.delete(locations).where(eq(locations.id, id));
  return 'ok';
}

// --- Import of the official town list -------------------------------------

export async function listLocationsForImport(): Promise<ExistingLocation[]> {
  return db
    .select({
      id: locations.id,
      parentId: locations.parentId,
      level: locations.level,
      nameBg: locations.nameBg,
      slugBg: locations.slugBg,
      slugEn: locations.slugEn,
      ekatte: locations.ekatte,
      lat: locations.lat,
      lng: locations.lng,
    })
    .from(locations)
    .where(inArray(locations.level, ['country', 'region', 'city']));
}

/** Applies a plan from `planTownImport` in one transaction. */
export async function applyTownImport(plan: ImportPlan): Promise<ImportSummary> {
  await db.transaction(async (tx) => {
    let countryId = plan.countryId;
    if (plan.createCountry) {
      const [country] = await tx
        .insert(locations)
        .values({
          level: 'country',
          parentId: null,
          nameBg: 'България',
          nameEn: 'Bulgaria',
          slugBg: 'balgariya',
          slugEn: 'bulgaria',
        })
        .returning({ id: locations.id });
      countryId = country!.id;
    }

    const regionIds = new Map<string, string>();
    for (const step of plan.regions) {
      if (step.kind === 'existing') {
        regionIds.set(step.code, step.id);
        if (step.patch) {
          await tx.update(locations).set({ ...step.patch, updatedAt: new Date() }).where(eq(locations.id, step.id));
        }
      } else {
        const [row] = await tx
          .insert(locations)
          .values({ ...step.values, parentId: countryId })
          .returning({ id: locations.id });
        regionIds.set(step.code, row!.id);
      }
    }

    for (const step of plan.towns) {
      if (step.kind === 'link') {
        await tx.update(locations).set({ ...step.patch, updatedAt: new Date() }).where(eq(locations.id, step.id));
      }
    }

    const creates = plan.towns.flatMap((step) =>
      step.kind === 'create' ? [{ ...step.values, parentId: regionIds.get(step.region)! }] : [],
    );
    if (creates.length > 0) await tx.insert(locations).values(creates);
  });

  return summarise(plan);
}

export async function listFeaturesAdmin() {
  return db
    .select()
    .from(features)
    .orderBy(asc(features.category), asc(features.sortOrder), asc(features.nameEn));
}

export async function createFeature(values: {
  key: string;
  category: string;
  nameBg: string;
  nameEn: string;
  icon?: string | null;
  sortOrder?: number;
  isFilterable?: boolean;
}) {
  const [row] = await db
    .insert(features)
    .values({
      key: slugify(values.key || values.nameEn),
      category: values.category || 'general',
      nameBg: values.nameBg,
      nameEn: values.nameEn,
      icon: values.icon || null,
      sortOrder: values.sortOrder ?? 0,
      isFilterable: values.isFilterable ?? true,
    })
    .returning({ id: features.id });
  return row!.id;
}

export async function updateFeature(
  id: string,
  values: {
    key: string;
    category: string;
    nameBg: string;
    nameEn: string;
    icon?: string | null;
    sortOrder?: number;
    isFilterable?: boolean;
  },
) {
  await db
    .update(features)
    .set({
      key: slugify(values.key),
      category: values.category || 'general',
      nameBg: values.nameBg,
      nameEn: values.nameEn,
      icon: values.icon || null,
      sortOrder: values.sortOrder ?? 0,
      isFilterable: values.isFilterable ?? true,
    })
    .where(eq(features.id, id));
}

export async function deleteFeature(id: string) {
  await db.delete(features).where(eq(features.id, id));
}

export async function findLocationBySlugPair(slugBg: string, slugEn: string) {
  const [row] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.slugBg, slugBg), eq(locations.slugEn, slugEn)))
    .limit(1);
  return row ?? null;
}
