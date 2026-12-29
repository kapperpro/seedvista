/** Makes a datapack that uses what Minecraft's own structures do not, to compare that as well. */
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { WORK } from './plan.mjs';
import { PACK_FORMAT } from './server.mjs';

const single = location => ({ element_type: 'minecraft:single_pool_element', location, processors: 'minecraft:empty', projection: 'rigid' });
const feature = { element_type: 'minecraft:feature_pool_element', feature: 'minecraft:oak', projection: 'rigid' };
const fountain = 'minecraft:village/plains/town_centers/plains_fountain_01';
const city = 'minecraft:ancient_city/city_center/city_center_1';
const between = (type, min, max, more = {}) => ({ type: `minecraft:${type}`, min_inclusive: { absolute: min }, max_inclusive: { absolute: max }, ...more });

const heights = {
  type: 'minecraft:weighted_list',
  distribution: [
    { weight: 2, data: between('uniform', -50, 40) },
    { weight: 1, data: between('biased_to_bottom', -60, 100, { inner: 8 }) },
    { weight: 1, data: between('very_biased_to_bottom', -60, 100, { inner: 3 }) },
    { weight: 1, data: between('trapezoid', -60, 101, { plateau: 20 }) },
    { weight: 1, data: { type: 'minecraft:constant', value: { above_bottom: 30 } } },
    { weight: 1, data: { type: 'minecraft:uniform', min_inclusive: { below_top: 100 }, max_inclusive: { below_top: 40 } } },
  ],
};
const general = { biomes: '#test:anywhere', spawn_overrides: {}, step: 'surface_structures' };
const jigsaw = (more = {}) => ({ type: 'minecraft:jigsaw', ...general, start_pool: 'test:mixed', size: 1, max_distance_from_center: 80, use_expansion_hack: false, start_height: { absolute: 0 }, ...more });
const setup = (placement, weight, pocket) => ({ placement, weight, air_pocket_probability: pocket, can_be_cold: true, mossiness: 0.2, overgrown: false, replace_with_blackstone: false, vines: false });

const structures = {
  heights: jigsaw({ start_height: heights, biomes: '#test:some' }),
  padded: jigsaw({ start_height: heights, dimension_padding: { bottom: 25, top: 60 } }),
  anchored: jigsaw({ start_pool: 'test:cities', start_jigsaw_name: 'minecraft:city_anchor', start_height: { absolute: 5 }, project_start_to_heightmap: 'OCEAN_FLOOR_WG', biomes: ['minecraft:plains', 'minecraft:ocean', 'minecraft:river', 'minecraft:deep_ocean', 'minecraft:savanna'] }),
  mesa: { type: 'minecraft:mineshaft', ...general, mineshaft_type: 'mesa', biomes: '#minecraft:is_forest' },
  fossil: { type: 'minecraft:nether_fossil', ...general, height: between('uniform', 40, 200) },
  pyramid: { type: 'minecraft:desert_pyramid', ...general },
  temple: { type: 'minecraft:jungle_temple', ...general },
  mansion: { type: 'minecraft:woodland_mansion', ...general, biomes: '#minecraft:is_overworld' },
  portal: { type: 'minecraft:ruined_portal', ...general, setups: [setup('in_mountain', 1, 0.3), setup('partly_buried', 2, 0), setup('underground', 1.5, 1), setup('on_ocean_floor', 0.5, 0.5)], biomes: '#minecraft:is_ocean' },
  city: { type: 'minecraft:end_city', ...general, biomes: '#minecraft:is_hill' },
};
const spread = (spacing, separation, salt, more = {}) => ({ type: 'minecraft:random_spread', spacing, separation, salt, ...more });
const set = (placement, entries) => ({ placement, structures: Object.entries(entries).map(([name, weight]) => ({ structure: `test:${name}`, weight })) });
const sets = {
  halved: set(spread(3, 1, 123456, { frequency: 0.5 }), { heights: 1, padded: 1 }),
  apart: set(spread(5, 2, 999, { spread_type: 'triangular', exclusion_zone: { other_set: 'test:halved', chunk_count: 1 } }), { mesa: 3, fossil: 2, portal: 1 }),
  first: set(spread(2, 0, 77, { frequency: 0.3, frequency_reduction_method: 'legacy_type_1' }), { anchored: 1 }),
  second: set(spread(4, 1, 5, { frequency: 0.6, frequency_reduction_method: 'legacy_type_2' }), { pyramid: 1, temple: 2 }),
  third: set(spread(4, 3, 6, { frequency: 0.7, frequency_reduction_method: 'legacy_type_3' }), { mansion: 5, portal: 3, city: 2 }),
  rings: set({ type: 'minecraft:concentric_rings', distance: 5, spread: 4, count: 60, preferred_biomes: '#minecraft:is_forest', salt: 0 }, { pyramid: 1, fossil: 1 }),
};
const files = {
  'pack.mcmeta': { filter: { block: [{ namespace: 'minecraft', path: 'worldgen/structure_set/(buried_treasures|swamp_huts)\\.json' }] } },
  'data/test/worldgen/template_pool/mixed.json': {
    fallback: 'minecraft:empty',
    elements: [
      { weight: 3, element: single(fountain) },
      { weight: 2, element: { element_type: 'minecraft:list_pool_element', projection: 'rigid', elements: [single(fountain), single(city)] } },
      { weight: 1, element: feature },
      { weight: 1, element: { element_type: 'minecraft:empty_pool_element' } },
    ],
  },
  'data/test/worldgen/template_pool/cities.json': { fallback: 'minecraft:empty', elements: [{ weight: 1, element: single(city) }, { weight: 2, element: single('minecraft:ancient_city/city_center/city_center_2') }] },
  'data/test/tags/worldgen/biome/anywhere.json': { values: ['#minecraft:is_overworld'] },
  'data/test/tags/worldgen/biome/some.json': { values: ['#minecraft:is_forest', 'minecraft:plains', { id: 'minecraft:river', required: false }, { id: 'nowhere:land', required: false }] },
  'data/minecraft/tags/worldgen/biome/has_structure/village_plains.json': { replace: true, values: ['minecraft:forest'] },
  'data/minecraft/tags/worldgen/biome/has_structure/trail_ruins.json': { values: ['minecraft:plains'] },
  'data/minecraft/worldgen/structure_set/villages.json': {
    placement: spread(9, 3, 10387312),
    structures: ['plains', 'desert', 'savanna', 'snowy', 'taiga'].map(name => ({ structure: `minecraft:village_${name}`, weight: 1 })),
  },
  ...Object.fromEntries(Object.entries(structures).map(([name, json]) => [`data/test/worldgen/structure/${name}.json`, json])),
  ...Object.fromEntries(Object.entries(sets).map(([name, json]) => [`data/test/worldgen/structure_set/${name}.json`, json])),
};

for (const [version, format] of Object.entries(PACK_FORMAT)) {
  const zip = new JSZip();
  files['pack.mcmeta'].pack = { ...format, description: 'Structures to compare' };
  for (const [name, json] of Object.entries(files)) zip.file(name, JSON.stringify(json, null, 1));
  fs.writeFileSync(path.join(WORK, 'packs', `structures-test-${version}.zip`), await zip.generateAsync({ type: 'nodebuffer' }));
}
