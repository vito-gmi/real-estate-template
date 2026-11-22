import { describe, expect, it } from 'vitest';
import dataset from '@/server/db/data/bulgaria-towns.json';
import { buildLocationOptions, focusFor, type LocationTreeNode } from './options';
import { isValidParent } from './rules';
import {
  IMPORTED_SORT_ORDER,
  planTownImport,
  summarise,
  type ExistingLocation,
  type TownDataset,
} from './town-import';

const towns = dataset as TownDataset;

describe('isValidParent', () => {
  it('keeps the country → region → town → district shape', () => {
    expect(isValidParent('city', 'region')).toBe(true);
    expect(isValidParent('district', 'city')).toBe(true);
    expect(isValidParent('region', 'country')).toBe(true);
    expect(isValidParent('region', null)).toBe(true);
    expect(isValidParent('district', 'region')).toBe(false);
    expect(isValidParent('city', null)).toBe(false);
    expect(isValidParent('country', 'region')).toBe(false);
  });
});

describe('buildLocationOptions', () => {
  const nodes: LocationTreeNode[] = [
    { id: 'r', name: 'Благоевград', level: 'region', parentId: null, lat: 42, lng: 23 },
    { id: 'bansko', name: 'Банско', level: 'city', parentId: 'r', lat: 41.83, lng: 23.48 },
    { id: 'sandanski', name: 'Сандански', level: 'city', parentId: 'r', lat: 41.56, lng: 23.28 },
    { id: 'centre', name: 'Център', level: 'district', parentId: 'bansko', lat: null, lng: null },
    { id: 'gramadeto', name: 'Грамадето', level: 'district', parentId: 'bansko', lat: 41.82, lng: 23.48 },
  ];

  it('offers every town on its own, followed by its districts', () => {
    expect(buildLocationOptions(nodes).map((option) => option.label)).toEqual([
      'Банско',
      'Банско — Център',
      'Банско — Грамадето',
      'Сандански',
    ]);
  });

  it('centres a district on its own pin, or on its town when it has none', () => {
    const options = buildLocationOptions(nodes);
    expect(focusFor(options, 'gramadeto')).toEqual({ lat: 41.82, lng: 23.48, zoom: 15 });
    expect(focusFor(options, 'centre')).toEqual({ lat: 41.83, lng: 23.48, zoom: 13 });
    expect(focusFor(options, 'sandanski')).toEqual({ lat: 41.56, lng: 23.28, zoom: 13 });
    expect(focusFor(options, 'missing')).toBeNull();
  });
});

describe('bundled town dataset', () => {
  it('has every province and the official 257 towns, all with coordinates', () => {
    expect(towns.regions).toHaveLength(28);
    expect(towns.towns).toHaveLength(257);
    expect(towns.towns.every((town) => town.lat !== null && town.lng !== null)).toBe(true);
  });

  it('gives every town a unique URL slug', () => {
    const slugs = towns.towns.map((town) => town.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).toContain('byala-ruse');
    expect(slugs).toContain('byala-varna');
  });
});

describe('planTownImport', () => {
  const seed: ExistingLocation[] = [
    { id: 'bg', parentId: null, level: 'country', nameBg: 'България', slugBg: 'balgariya', slugEn: 'bulgaria', ekatte: null, lat: null, lng: null },
    { id: 'sofia-grad', parentId: 'bg', level: 'region', nameBg: 'София-град', slugBg: 'sofia-grad', slugEn: 'sofia-grad', ekatte: null, lat: null, lng: null },
    { id: 'blg', parentId: 'bg', level: 'region', nameBg: 'Благоевград', slugBg: 'blagoevgrad', slugEn: 'blagoevgrad', ekatte: null, lat: null, lng: null },
    { id: 'sofia', parentId: 'sofia-grad', level: 'city', nameBg: 'София', slugBg: 'sofia', slugEn: 'sofia', ekatte: null, lat: 42.69, lng: 23.32 },
    { id: 'bansko', parentId: 'blg', level: 'city', nameBg: 'Банско', slugBg: 'bansko', slugEn: 'bansko', ekatte: null, lat: null, lng: null },
  ];

  const plan = planTownImport(towns, seed);
  const step = (ekatte: string) => plan.towns.find((entry) => entry.ekatte === ekatte)!;

  it('links towns that already exist instead of duplicating them', () => {
    expect(step('68134')).toMatchObject({ kind: 'link', id: 'sofia', patch: { ekatte: '68134' } });
    // Existing coordinates are kept; missing ones are filled in.
    expect(step('68134')).not.toHaveProperty('patch.lat');
    expect(step('02676')).toMatchObject({ kind: 'link', id: 'bansko', patch: { ekatte: '02676', lat: expect.any(Number) } });
  });

  it('matches provinces by name and creates the missing ones under the country', () => {
    const regions = new Map(plan.regions.map((entry) => [entry.code, entry]));
    expect(regions.get('SOF')).toMatchObject({ kind: 'existing', id: 'sofia-grad' });
    expect(regions.get('BLG')).toMatchObject({ kind: 'existing', id: 'blg' });
    expect(regions.get('SFO')).toMatchObject({ kind: 'create' });
    expect(plan.countryId).toBe('bg');
    expect(plan.createCountry).toBe(false);
  });

  it('creates the rest hidden, after the curated towns', () => {
    expect(step('65334')).toMatchObject({
      kind: 'create',
      region: 'BLG',
      values: { nameBg: 'Сандански', slugEn: 'sandanski', isActive: false, sortOrder: IMPORTED_SORT_ORDER },
    });
    expect(summarise(plan)).toEqual({ townsToCreate: 255, townsToLink: 2, regionsToCreate: 26 });
  });

  it('avoids a slug another town already uses', () => {
    const clash = planTownImport(towns, [
      ...seed,
      { id: 'other', parentId: 'blg', level: 'city', nameBg: 'Друг', slugBg: 'sandanski', slugEn: 'sandanski', ekatte: null, lat: null, lng: null },
    ]);
    expect(clash.towns.find((entry) => entry.ekatte === '65334')).toMatchObject({
      kind: 'create',
      values: { slugBg: 'sandanski-blagoevgrad' },
    });
  });

  it('does nothing the second time', () => {
    const imported: ExistingLocation[] = [
      ...seed.map((row) => ({ ...row })),
      ...towns.towns.map((town) => ({
        id: town.ekatte,
        parentId: 'x',
        level: 'city' as const,
        nameBg: town.nameBg,
        slugBg: town.slug,
        slugEn: town.slug,
        ekatte: town.ekatte,
        lat: town.lat,
        lng: town.lng,
      })),
      ...towns.regions.map((region) => ({
        id: region.code,
        parentId: 'bg',
        level: 'region' as const,
        nameBg: region.nameBg,
        slugBg: region.slug,
        slugEn: region.slug,
        ekatte: region.code,
        lat: region.lat,
        lng: region.lng,
      })),
    ];
    expect(summarise(planTownImport(towns, imported))).toEqual({
      townsToCreate: 0,
      townsToLink: 0,
      regionsToCreate: 0,
    });
  });
});
