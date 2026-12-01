import type { LocationLevel } from '@/lib/domain/enums';

/**
 * Planning the "Import Bulgarian towns" action.
 *
 * Pure: it compares the bundled dataset (src/server/db/data/bulgaria-towns.json)
 * with what is already in the database and returns what to create and what
 * to link, so it can be tested without a database and re-run safely.
 *
 * - A place already carrying the official code is left alone.
 * - A town already present under the same province by name (e.g. from the
 *   seed data) is linked: it gets the code and, if it has none, coordinates.
 *   Its names, slugs and visibility are never changed.
 * - Everything else is created **hidden**, so importing changes nothing on
 *   the public site until staff switch a town on.
 * - Town slugs appear alone in public URLs (/for-sale/sandanski), so a slug
 *   any other town already uses gets the province appended.
 */

export type DatasetRegion = {
  readonly code: string;
  readonly nameBg: string;
  readonly nameEn: string;
  readonly slug: string;
  readonly lat: number | null;
  readonly lng: number | null;
};

export type DatasetTown = {
  readonly ekatte: string;
  readonly nameBg: string;
  readonly nameEn: string;
  readonly region: string;
  readonly slug: string;
  readonly lat: number | null;
  readonly lng: number | null;
};

export type TownDataset = {
  readonly regions: readonly DatasetRegion[];
  readonly towns: readonly DatasetTown[];
};

export type ExistingLocation = {
  readonly id: string;
  readonly parentId: string | null;
  readonly level: LocationLevel;
  readonly nameBg: string;
  readonly slugBg: string;
  readonly slugEn: string;
  readonly ekatte: string | null;
  readonly lat: number | null;
  readonly lng: number | null;
};

export type NewPlace = {
  readonly level: 'region' | 'city';
  readonly nameBg: string;
  readonly nameEn: string;
  readonly slugBg: string;
  readonly slugEn: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly ekatte: string;
  readonly isActive: boolean;
  readonly sortOrder: number;
};

export type RegionStep =
  | { readonly code: string; readonly kind: 'existing'; readonly id: string; readonly patch: Patch | null }
  | { readonly code: string; readonly kind: 'create'; readonly values: NewPlace };

export type TownStep =
  | { readonly ekatte: string; readonly kind: 'skip' }
  | { readonly ekatte: string; readonly kind: 'link'; readonly id: string; readonly patch: Patch }
  | { readonly ekatte: string; readonly kind: 'create'; readonly region: string; readonly values: NewPlace };

export type Patch = { readonly ekatte?: string; readonly lat?: number; readonly lng?: number };

export type ImportPlan = {
  /** The country row new regions hang under, or null to create one / use none. */
  readonly countryId: string | null;
  readonly createCountry: boolean;
  readonly regions: readonly RegionStep[];
  readonly towns: readonly TownStep[];
};

/** Imported towns sort after the hand-curated ones within a province. */
export const IMPORTED_SORT_ORDER = 100;

const normalise = (value: string) =>
  value
    .toLocaleLowerCase('bg')
    .replace(/\bобласт\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Names this dataset uses for a province, plus common alternatives. */
function regionAliases(region: DatasetRegion): string[] {
  const aliases = [region.nameBg];
  if (region.code === 'SOF') aliases.push('София (столица)', 'София град', 'Столична');
  if (region.code === 'SFO') aliases.push('Софийска', 'София област', 'София');
  return aliases.map(normalise);
}

function coordinatePatch(existing: ExistingLocation, lat: number | null, lng: number | null): Patch {
  return existing.lat === null && existing.lng === null && lat !== null && lng !== null
    ? { lat, lng }
    : {};
}

export function planTownImport(
  dataset: TownDataset,
  existing: readonly ExistingLocation[],
): ImportPlan {
  const byCode = new Map(existing.filter((row) => row.ekatte).map((row) => [row.ekatte!, row]));
  const country = existing.find((row) => row.level === 'country') ?? null;
  const existingRegions = existing.filter((row) => row.level === 'region');
  const existingCities = existing.filter((row) => row.level === 'city');

  // --- Provinces ----------------------------------------------------------
  const regionSteps: RegionStep[] = [];
  const regionIdByCode = new Map<string, string | null>();
  const regionSlugByCode = new Map<string, string>();
  const claimedRegions = new Set<string>();

  for (const region of dataset.regions) {
    regionSlugByCode.set(region.code, region.slug);
    const aliases = regionAliases(region);
    const match =
      byCode.get(region.code) ??
      existingRegions.find(
        (row) =>
          !claimedRegions.has(row.id) &&
          (aliases.includes(normalise(row.nameBg)) || row.slugEn === region.slug),
      );

    if (match) {
      claimedRegions.add(match.id);
      regionIdByCode.set(region.code, match.id);
      const patch: Patch = {
        ...(match.ekatte ? {} : { ekatte: region.code }),
        ...coordinatePatch(match, region.lat, region.lng),
      };
      regionSteps.push({
        code: region.code,
        kind: 'existing',
        id: match.id,
        patch: Object.keys(patch).length > 0 ? patch : null,
      });
    } else {
      regionIdByCode.set(region.code, null);
      regionSteps.push({
        code: region.code,
        kind: 'create',
        values: {
          level: 'region',
          nameBg: region.nameBg,
          nameEn: region.nameEn,
          slugBg: region.slug,
          slugEn: region.slug,
          lat: region.lat,
          lng: region.lng,
          ekatte: region.code,
          isActive: true,
          sortOrder: IMPORTED_SORT_ORDER,
        },
      });
    }
  }

  // --- Towns ---------------------------------------------------------------
  const takenSlugs = new Set(existingCities.flatMap((row) => [row.slugBg, row.slugEn]));
  const townSteps: TownStep[] = [];

  for (const town of dataset.towns) {
    if (byCode.has(town.ekatte)) {
      townSteps.push({ ekatte: town.ekatte, kind: 'skip' });
      continue;
    }

    const regionId = regionIdByCode.get(town.region) ?? null;
    const sameName = regionId
      ? existingCities.find(
          (row) =>
            row.parentId === regionId && !row.ekatte && normalise(row.nameBg) === normalise(town.nameBg),
        )
      : undefined;

    if (sameName) {
      townSteps.push({
        ekatte: town.ekatte,
        kind: 'link',
        id: sameName.id,
        patch: { ekatte: town.ekatte, ...coordinatePatch(sameName, town.lat, town.lng) },
      });
      continue;
    }

    let slug = town.slug;
    if (takenSlugs.has(slug)) slug = `${town.slug}-${regionSlugByCode.get(town.region) ?? town.region.toLowerCase()}`;
    if (takenSlugs.has(slug)) slug = `${slug}-${town.ekatte}`;
    takenSlugs.add(slug);

    townSteps.push({
      ekatte: town.ekatte,
      kind: 'create',
      region: town.region,
      values: {
        level: 'city',
        nameBg: town.nameBg,
        nameEn: town.nameEn,
        slugBg: slug,
        slugEn: slug,
        lat: town.lat,
        lng: town.lng,
        ekatte: town.ekatte,
        isActive: false,
        sortOrder: IMPORTED_SORT_ORDER,
      },
    });
  }

  return {
    countryId: country?.id ?? null,
    createCountry: !country && regionSteps.some((step) => step.kind === 'create') && existingRegions.length === 0,
    regions: regionSteps,
    towns: townSteps,
  };
}

export type ImportSummary = {
  readonly townsToCreate: number;
  readonly townsToLink: number;
  readonly regionsToCreate: number;
};

export function summarise(plan: ImportPlan): ImportSummary {
  return {
    townsToCreate: plan.towns.filter((step) => step.kind === 'create').length,
    townsToLink: plan.towns.filter((step) => step.kind === 'link').length,
    regionsToCreate: plan.regions.filter((step) => step.kind === 'create').length,
  };
}
