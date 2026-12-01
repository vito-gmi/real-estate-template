// Builds src/server/db/data/bulgaria-towns.json — every Bulgarian town (град)
// with its province and centre coordinates, for Admin → Taxonomies → Import.
//
// Inputs (download them first; see docs/locations.md):
//   1. The EKATTE register as JSON, unzipped, from the National Statistical
//      Institute: https://www.nsi.bg/nrnm/index.php/ekatte/index → "JSON".
//      Provides the official list of towns, their provinces and English names.
//   2. Wikidata SPARQL results (JSON) with ?ekatte ?coord for those towns.
//      Wikidata is CC0. Query used:
//        SELECT ?ekatte ?item ?coord WHERE {
//          VALUES ?ekatte { "65334" ... }   # every town's EKATTE code
//          ?item wdt:P3990 ?ekatte . OPTIONAL { ?item wdt:P625 ?coord } }
//
// Usage:
//   node scripts/build-bulgaria-towns.mjs <ekatte-json-dir> <coords.json> > src/server/db/data/bulgaria-towns.json
//   node scripts/build-bulgaria-towns.mjs <ekatte-json-dir> --codes   # prints the codes for the query

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [ekatteDir, coordsFile] = process.argv.slice(2);
if (!ekatteDir || !coordsFile) {
  console.error('usage: build-bulgaria-towns.mjs <ekatte-json-dir> <coords.json | --codes>');
  process.exit(1);
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));

const CYRILLIC = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
};
// Same rules as slugify() in src/lib/utils.ts.
const slugify = (input) =>
  input
    .toLowerCase()
    .split('')
    .map((char) => CYRILLIC[char] ?? char)
    .join('')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

const atte = readJson(join(ekatteDir, 'ek_atte.json'));
const provinces = readJson(join(ekatteDir, 'ek_obl.json')).filter((row) => row.oblast);
// The last row of ek_atte.json is report metadata, not a place.
const meta = atte.find((row) => !row.ekatte) ?? {};
const towns = atte.filter((row) => row.t_v_m === 'гр.');

if (coordsFile === '--codes') {
  console.log(towns.map((town) => `"${town.ekatte}"`).sort().join(' '));
  process.exit(0);
}

// Wikidata may hold several coordinate statements per place (all within a
// couple of kilometres); their average is a fine "town centre".
const points = new Map();
for (const row of readJson(coordsFile).results.bindings) {
  const match = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(row.coord?.value ?? '');
  if (!match) continue;
  const list = points.get(row.ekatte.value) ?? [];
  list.push([Number(match[2]), Number(match[1])]);
  points.set(row.ekatte.value, list);
}
const round = (value) => Math.round(value * 1e5) / 1e5;
function centre(ekatte) {
  const list = points.get(ekatte);
  if (!list?.length) return { lat: null, lng: null };
  const lat = list.reduce((sum, [value]) => sum + value, 0) / list.length;
  const lng = list.reduce((sum, [, value]) => sum + value, 0) / list.length;
  return { lat: round(lat), lng: round(lng) };
}

// "София (столица)" is the capital; "София" the surrounding province. Use the
// names people (and this template's seed data) actually use.
const PROVINCE_NAMES = {
  SOF: { nameBg: 'София-град', nameEn: 'Sofia City', slug: 'sofia-grad' },
  SFO: { nameBg: 'Софийска област', nameEn: 'Sofia Province', slug: 'sofiyska-oblast' },
};

const regions = provinces
  .map((province) => {
    const names = PROVINCE_NAMES[province.oblast] ?? {
      nameBg: province.name,
      nameEn: province.name_en,
      slug: slugify(province.name_en),
    };
    return { code: province.oblast, ...names, ...centre(province.ekatte) };
  })
  .sort((a, b) => a.nameBg.localeCompare(b.nameBg, 'bg'));

const regionByCode = new Map(regions.map((region) => [region.code, region]));
const nameCount = new Map();
for (const town of towns) nameCount.set(town.name_en, (nameCount.get(town.name_en) ?? 0) + 1);

const out = towns
  .map((town) => {
    const region = regionByCode.get(town.oblast);
    if (!region) throw new Error(`Unknown province ${town.oblast} for ${town.name}`);
    // Town slugs appear in public URLs on their own (/for-sale/byala), so two
    // towns with one name get their province appended.
    const base = slugify(town.name_en);
    return {
      ekatte: town.ekatte,
      nameBg: town.name,
      nameEn: town.name_en,
      region: town.oblast,
      municipalityBg: town.obshtina_name,
      slug: nameCount.get(town.name_en) > 1 ? `${base}-${region.slug}` : base,
      ...centre(town.ekatte),
    };
  })
  .sort((a, b) => a.region.localeCompare(b.region) || a.nameBg.localeCompare(b.nameBg, 'bg'));

const missing = out.filter((town) => town.lat === null).map((town) => town.nameBg);
if (missing.length) console.error(`No coordinates for: ${missing.join(', ')}`);

const dataset = {
  source: {
    towns: 'National Statistical Institute of Bulgaria, EKATTE register (https://www.nsi.bg/nrnm/)',
    townsAsOf: meta['Данните са актуални към'] ?? null,
    coordinates: 'Wikidata (CC0), P625 matched on EKATTE code P3990',
    generatedBy: 'scripts/build-bulgaria-towns.mjs',
  },
  regions,
  towns: out,
};
process.stdout.write(`${JSON.stringify(dataset, null, 2)}\n`);
console.error(`${regions.length} regions, ${out.length} towns`);
