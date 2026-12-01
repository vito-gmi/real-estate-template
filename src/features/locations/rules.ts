import type { LocationLevel } from '@/lib/domain/enums';

/**
 * The shape of the location hierarchy: country → region (oblast) → town or
 * village → district. Everything that creates or moves a location goes
 * through these rules, so a district can never end up directly under a region
 * (which would break the city/district URL scheme).
 */

export const childLevelOf: Readonly<Record<LocationLevel, LocationLevel | null>> = {
  country: 'region',
  region: 'city',
  city: 'district',
  district: null,
};

export function isValidParent(level: LocationLevel, parentLevel: LocationLevel | null): boolean {
  switch (level) {
    case 'country':
      return parentLevel === null;
    case 'region':
      // Forks may or may not keep a country root.
      return parentLevel === null || parentLevel === 'country';
    case 'city':
      return parentLevel === 'region';
    case 'district':
      return parentLevel === 'city';
  }
}

/** Default zoom when centring a map on a place of this level. */
export const focusZoom: Readonly<Record<LocationLevel, number>> = {
  country: 7,
  region: 9,
  city: 13,
  district: 15,
};
