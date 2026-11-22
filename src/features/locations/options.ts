import type { LocationLevel } from '@/lib/domain/enums';
import { focusZoom } from './rules';

/**
 * The "where is this property" choices shared by the listing editor and the
 * submission approval dialog.
 *
 * Every town can be chosen on its own — a small town such as Sandanski needs
 * no invented "Centre" district — and its districts follow it as
 * "Town — District". Each option carries a map centre: the place's own
 * coordinates, or its town's when a district has none.
 */

export type LocationTreeNode = {
  readonly id: string;
  readonly name: string;
  readonly level: LocationLevel;
  readonly parentId: string | null;
  readonly lat: number | null;
  readonly lng: number | null;
};

export type MapFocus = { readonly lat: number; readonly lng: number; readonly zoom: number };

export type LocationOption = {
  readonly value: string;
  readonly label: string;
  readonly level: 'city' | 'district';
  readonly focus: MapFocus | null;
};

function focusOf(node: LocationTreeNode, fallback?: LocationTreeNode): MapFocus | null {
  if (node.lat !== null && node.lng !== null) {
    return { lat: node.lat, lng: node.lng, zoom: focusZoom[node.level] };
  }
  if (fallback && fallback.lat !== null && fallback.lng !== null) {
    return { lat: fallback.lat, lng: fallback.lng, zoom: focusZoom[fallback.level] };
  }
  return null;
}

/** Towns in the given order, each followed by its districts. */
export function buildLocationOptions(nodes: readonly LocationTreeNode[]): LocationOption[] {
  const districtsByCity = new Map<string, LocationTreeNode[]>();
  for (const node of nodes) {
    if (node.level !== 'district' || !node.parentId) continue;
    const list = districtsByCity.get(node.parentId) ?? [];
    list.push(node);
    districtsByCity.set(node.parentId, list);
  }

  return nodes
    .filter((node) => node.level === 'city')
    .flatMap((city) => [
      { value: city.id, label: city.name, level: 'city' as const, focus: focusOf(city) },
      ...(districtsByCity.get(city.id) ?? []).map((district) => ({
        value: district.id,
        label: `${city.name} — ${district.name}`,
        level: 'district' as const,
        focus: focusOf(district, city),
      })),
    ]);
}

export function focusFor(options: readonly LocationOption[], id: string | undefined): MapFocus | null {
  if (!id) return null;
  return options.find((option) => option.value === id)?.focus ?? null;
}
