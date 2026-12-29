/**
 * Makes small packs that each hold one thing the viewer cannot show, and checks that it says so,
 * and that it says nothing about worlds it can show. Usage: node tools/check-warnings.mjs [packs or mods to report on]
 */
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, root: path.join(import.meta.dirname, '..'), logLevel: 'error', server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' });
const [{ readDatapack, mergeRegistries }, { resolveDimension, listDimensions }, { loadVanilla }, { accepts, VERSIONS }, { createGenerator }, { loadStructures }, { StructureFinder }] = await Promise.all(
  ['datapack', 'dimension', 'vanilla', 'versions', 'generator', 'structureData', 'structures'].map(name => server.ssrLoadModule(`/src/worldgen/${name}.ts`)));

const vanilla = Object.fromEntries(await Promise.all(VERSIONS.map(async ({ id }) => [id, await loadVanilla(id, () => {})])));
let failures = 0;
const check = (name, isRight, detail = '') => {
  if (!isRight) failures += 1;
  console.log(`${isRight ? 'ok    ' : 'FAILED'} ${name}${detail && `: ${detail}`}`);
};

/** What is said about packs, by the packs themselves and about each dimension. */
async function report(files, version, only) {
  const packs = [];
  for (const file of files) packs.push((await readDatapack(file)).forVersion(version));
  const registries = mergeRegistries(vanilla[version], packs);
  const dimensions = {};
  for (const id of only ? [only] : listDimensions(registries)) {
    try {
      dimensions[id] = resolveDimension(registries, id, vanilla[version], version).warnings;
    } catch (error) {
      dimensions[id] = [`ERROR ${error.message}`];
    }
  }
  return { packs, said: packs.flatMap(pack => [...pack.warnings, ...pack.codeWarnings]), dimensions };
}

async function zip(files, name = 'test.zip') {
  const made = new JSZip();
  if (!('pack.mcmeta' in files) && name.endsWith('.zip')) made.file('pack.mcmeta', JSON.stringify({ pack: { pack_format: 48, description: '' } }));
  for (const [at, content] of Object.entries(files)) made.file(at, typeof content === 'string' ? content : JSON.stringify(content));
  return new File([await made.generateAsync({ type: 'arraybuffer' })], name);
}

for (const { id } of VERSIONS) {
  const { dimensions } = await report([], id);
  for (const [dimension, said] of Object.entries(dimensions)) check(`vanilla ${id} ${dimension} is quiet`, said.length === 0, said.join(' | '));
}

const base = vanilla['1.21.1'];
const overworld = 'data/minecraft/dimension/overworld.json';
const settings = 'data/minecraft/worldgen/noise_settings/overworld.json';
const clone = structuredClone;
const dimension = biome_source => ({ ...clone(base.dimension['minecraft:overworld']), generator: { type: 'minecraft:noise', settings: 'minecraft:overworld', biome_source } });
const changed = change => { const json = clone(base.noise_settings['minecraft:overworld']); change(json); return { [settings]: json }; };
const withCarver = carver => ({ 'data/minecraft/worldgen/configured_carver/cave.json': carver });
const cave = base.configured_carver['minecraft:cave'];

/** Name, files, and what has to be said about the overworld. Null for nothing. */
const CASES = [
  ['an empty pack', {}, null],
  ['unknown density function', changed(s => { s.noise_router.final_density = { type: 'mymod:swirl' }; }), /density functions of type mymod:swirl/],
  ['unknown density function for the climate only', changed(s => { s.noise_router.temperature = { type: 'mymod:heat' }; }), /mymod:heat/],
  ['unknown density function inside a spline', changed(s => { s.noise_router.final_density = { type: 'minecraft:spline', spline: { coordinate: { type: 'mymod:deep' }, points: [{ location: 0, value: 1, derivative: 0 }] } }; }), /mymod:deep/],
  ['density function without a type', changed(s => { s.noise_router.final_density = {}; }), /\(none\)/],
  ['missing density function', changed(s => { s.noise_router.final_density = 'mypack:nowhere'; }), /ERROR .*density function mypack:nowhere/],
  ['missing noise', changed(s => { s.noise_router.final_density = { type: 'minecraft:noise', noise: 'mypack:static' }; }), /ERROR .*noise mypack:static/],
  ['missing noise in a surface rule', changed(s => { s.surface_rule = { type: 'minecraft:condition', if_true: { type: 'minecraft:noise_threshold', noise: 'mypack:dots', min_threshold: 0, max_threshold: 1 }, then_run: { type: 'minecraft:bandlands' } }; }), /ERROR .*noise mypack:dots/],
  ['unknown surface rule', changed(s => { s.surface_rule = { type: 'minecraft:sequence', sequence: [{ type: 'mymod:paint' }, s.surface_rule] }; }), /rules of type mymod:paint/],
  ['unknown condition', changed(s => { s.surface_rule = { type: 'minecraft:condition', if_true: { type: 'minecraft:not', invert: { type: 'mymod:moon' } }, then_run: s.surface_rule }; }), /mymod:moon/],
  ['other fluid', changed(s => { s.default_fluid = { Name: 'mymod:acid' }; }), /mymod:acid/],
  ['unknown biome source', { [overworld]: dimension({ type: 'mymod:layers' }) }, /"mymod:layers" is not supported/],
  ['unknown biome layout', { [overworld]: dimension({ type: 'minecraft:multi_noise', preset: 'mymod:layout' }) }, /ERROR .*mymod:layout/],
  ['biome layout under another name', { [overworld]: dimension({ type: 'minecraft:multi_noise', preset: 'mypack:layout' }), 'data/mypack/worldgen/multi_noise_biome_source_parameter_list/layout.json': { preset: 'minecraft:nether' } }, null],
  ['empty list of biomes', { [overworld]: dimension({ type: 'minecraft:multi_noise', biomes: [] }) }, /list of biomes is empty/],
  ['checkerboard of biomes', { [overworld]: dimension({ type: 'minecraft:checkerboard', biomes: ['minecraft:plains', 'minecraft:desert'] }) }, null],
  ['checkerboard with a tag', { [overworld]: dimension({ type: 'minecraft:checkerboard', biomes: '#minecraft:is_ocean' }) }, /biome tags \(#minecraft:is_ocean\)/],
  ['single biome', { [overworld]: dimension({ type: 'minecraft:fixed', biome: 'minecraft:desert' }) }, null],
  ['other generator', { [overworld]: { type: 'minecraft:overworld', generator: { type: 'minecraft:flat' } } }, /ERROR .*"flat" generator/],
  ['missing dimension type', { [overworld]: { ...base.dimension['minecraft:overworld'], type: 'mypack:tall' } }, /ERROR .*missing dimension type/],
  ['unknown carver', withCarver({ type: 'mymod:worm', config: { probability: 1 } }), /Caves are missing: carvers minecraft:cave/],
  ['carver with other random numbers', withCarver({ ...cave, config: { ...cave.config, y: { type: 'minecraft:trapezoid', min_inclusive: { absolute: 0 }, max_inclusive: { absolute: 9 } } } }), /Caves are in other places/],
  ['carver that is switched off', withCarver({ type: 'mymod:worm', config: { probability: 0 } }), null],
];
/** The same in the format of 26.3 and later. The packs say that they are for 1.21.1, which is left out here. */
const NEW = VERSIONS[0].id;
const modern = { material_rule: 'minecraft:overworld', noise: { min_y: -64, height: 384 }, default_fluid: 'minecraft:water', sea_level: 63, noise_router: { ...Object.fromEntries(['chunk_surface_level', 'continents', 'depth', 'erosion', 'final_density', 'ridges', 'temperature', 'vegetation'].map(name => [name, `minecraft:overworld/${name}`])) } };
const renewed = (change, more = {}) => { const json = clone(modern); change(json); return { [settings]: json, ...more }; };
const density = (json, more) => renewed(s => { s.noise_router.final_density = json; }, more);
const axes = (xz, y, mode = 'minecraft:interpolate_linear') => ({ x: { cell_size: xz, mode }, y: { cell_size: y, mode }, z: { cell_size: xz, mode } });
const upscale = (input, ...cells) => ({ type: 'minecraft:upscale', input, ...axes(...cells) });
const ground = 'minecraft:overworld/sloped_cheese';
const MODERN = [
  ['new format', renewed(() => {}), null],
  ['new format: functions that only have other names', density({ type: 'minecraft:sub', left: { type: 'minecraft:div', left: ground, right: { type: 'minecraft:reciprocal', input: 2 } }, right: { type: 'minecraft:lerp', alpha: 0.5, first: 'minecraft:y', second: { type: 'minecraft:negate', input: ground } } }), null],
  ['new format: function without counterpart', density({ type: 'minecraft:pow', base: ground, exponent: 2 }), /density functions of type minecraft:pow/],
  ['new format: gradient along x', density({ type: 'minecraft:gradient', axis: 'x', from_coordinate: 0, to_coordinate: 9, from_value: 0, to_value: 1 }), /minecraft:gradient/],
  ['new format: outer islands alone', density({ type: 'minecraft:end_outer_islands' }), /minecraft:end_outer_islands/],
  ['new format: smoothed twice alike', density({ type: 'minecraft:min', left: upscale(ground, 4, 8), right: upscale('minecraft:y', 4, 8) }), null],
  ['new format: smoothed in two ways', density({ type: 'minecraft:min', left: upscale(ground, 4, 8), right: upscale('minecraft:y', 8, 8) }), /only roughly right/],
  ['new format: smoothed in curves', density(upscale(ground, 4, 8, 'minecraft:interpolate_cubic')), /only roughly right/],
  ['new format: missing density function', density('my:nowhere'), /ERROR .*my:nowhere/],
  ['new format: missing rule', renewed(s => { s.material_rule = 'my:nothing'; }), /ERROR .*material rule my:nothing/],
  ['new format: rule in a circle', renewed(s => { s.material_rule = 'my:a'; }, { 'data/my/worldgen/material_rule/a.json': { type: 'minecraft:sequence', sequence: ['my:a'] } }), /ERROR .*leads back to itself/],
  ['new format: rule and condition from files', renewed(s => { s.material_rule = 'my:a'; }, { 'data/my/worldgen/material_rule/a.json': { type: 'minecraft:sequence', sequence: [{ type: 'minecraft:condition', if_true: 'my:b', then_run: { type: 'minecraft:block', result_state: 'minecraft:dirt' } }, { type: 'minecraft:block', result_state: { id: 'minecraft:tuff' } }] }, 'data/my/worldgen/material_condition/b.json': { type: 'minecraft:hole' } }), null],
  ['new format: unknown condition', renewed(s => { s.material_rule = { type: 'minecraft:sequence', sequence: [{ type: 'minecraft:condition', if_true: { type: 'mymod:moon' }, then_run: 'minecraft:overworld' }, 'minecraft:overworld'] }; }), /mymod:moon/],
  ['new format: rules that leave gaps', renewed(s => { s.material_rule = { type: 'minecraft:condition', if_true: { type: 'minecraft:hole' }, then_run: 'minecraft:overworld' }; }), /would leave holes/],
  ['new format: carver', { 'data/minecraft/worldgen/carver/cave.json': { ...vanilla[NEW].configured_carver['minecraft:cave'], count: { type: 'minecraft:clamped_normal', mean: 3, deviation: 1, min_inclusive: 0, max_inclusive: 9 } } }, /Caves are in other places/],
  ['new format: unknown carver', { 'data/minecraft/worldgen/carver/cave.json': { type: 'mymod:worm', probability: 1 } }, /Caves are missing/],
].map(entry => [...entry, NEW]);
for (const [name, files, wanted, version = '1.21.1'] of [...CASES, ...MODERN]) {
  const { said, dimensions } = await report([await zip(files)], version, 'minecraft:overworld');
  const text = dimensions['minecraft:overworld'].join(' | ');
  const own = said.filter(line => !line.startsWith('No terrain files') && !(version === NEW && line.startsWith('Made for another'))).join(' | ');
  check(name, own === '' && (wanted ? wanted.test(text) : text === ''), [own, text].filter(Boolean).join(' || '));
}

const CAMPS = 18;
/** What is said about the structures of a dimension, and which are known. */
async function reportStructures(files, version, id = 'minecraft:overworld') {
  const packs = await Promise.all(files.map(async file => (await readDatapack(file)).forVersion(version)));
  const config = resolveDimension(mergeRegistries(vanilla[version], packs), id, vanilla[version], version);
  return new StructureFinder(config, createGenerator(config, 1n), await loadStructures(version, packs), 1n);
}
for (const { id } of VERSIONS) {
  for (const [dimension, count] of [['minecraft:overworld', ['1.21.1', '26.2'].includes(id) ? 29 : 29 + CAMPS], ['minecraft:the_nether', 4], ['minecraft:the_end', 1]]) {
    const { warnings, kinds } = await reportStructures([], id, dimension);
    check(`structures of vanilla ${id} ${dimension} are quiet`, warnings.length === 0 && kinds.length === count, [kinds.length, ...warnings].join(' | '));
  }
}
const hut = { type: 'minecraft:swamp_hut', biomes: '#minecraft:is_forest', spawn_overrides: {}, step: 'surface_structures' };
const pool = element => ({ fallback: 'minecraft:empty', elements: [{ weight: 1, element }] });
const house = { type: 'minecraft:jigsaw', ...hut, start_pool: 'my:start', size: 1, max_distance_from_center: 80, use_expansion_hack: false, start_height: { absolute: 0 } };
const spread = { type: 'minecraft:random_spread', spacing: 9, separation: 3, salt: 7 };
const structure = (json, more = {}, placement = spread, entries = [{ structure: 'my:thing', weight: 1 }]) => ({
  ...(json && { 'data/my/worldgen/structure/thing.json': json }), 'data/my/worldgen/structure_set/things.json': { placement, structures: entries }, ...more,
});
const start = (element, more) => structure({ ...house, type: 'minecraft:jigsaw' }, { 'data/my/worldgen/template_pool/start.json': pool(element), ...more });
const plains = 'minecraft:village/plains/town_centers/plains_fountain_01';
/** Name, files, what has to be said about structures, whether the structure can be shown. */
for (const [name, files, wanted, isShown] of [
  ['a structure', structure(hut), null, true],
  ['structure of a mod', structure({ ...hut, type: 'mymod:tower' }), /program code of a mod, so their positions are unknown: my:thing/, false],
  ['structure of a mod in biomes that are not there', structure({ ...hut, type: 'mymod:tower', biomes: ['minecraft:the_end'] }), null, false],
  ['structure of a mod next to another', structure({ ...hut, type: 'mymod:tower' }, {}, spread, [{ structure: 'my:thing', weight: 1 }, { structure: 'minecraft:igloo', weight: 1 }]), /structures in wrong places: my:things/, false],
  ['kept away from something spread by a mod', structure(hut, { 'data/my/worldgen/structure_set/far.json': { placement: { type: 'mymod:everywhere' }, structures: [{ structure: 'minecraft:igloo', weight: 1 }] } }, { ...spread, exclusion_zone: { other_set: 'my:far', chunk_count: 4 } }), /structures in wrong places: my:things/, true],
  ['spread by a mod', structure(hut, {}, { type: 'mymod:everywhere' }), /spread by program code of a mod.*my:things/, false],
  ['missing structure', structure(null), /structures that are missing: my:thing/, false],
  ['missing biome tag', structure({ ...hut, biomes: '#mylib:cold' }), /biome tags that no file defines.*mylib:cold/, false],
  ['jigsaw structure', start({ element_type: 'minecraft:single_pool_element', location: plains }), null, true],
  ['jigsaw structure without its first pool', structure({ ...house, type: 'minecraft:jigsaw' }), /first piece of these structures is missing.*my:thing/, false],
  ['jigsaw structure without its first piece', start({ element_type: 'minecraft:single_pool_element', location: 'my:nothing' }), /first piece of these structures is missing.*my:thing/, false],
  ['jigsaw structure with a piece of a mod', start({ element_type: 'mymod:room' }), /start with something unknown.*my:thing/, false],
  ['broken structure file', { 'data/my/worldgen/structure/thing.json': '{' }, /could not be read: data\/my\/worldgen\/structure\/thing\.json/, false],
]) {
  const { warnings, kinds } = await reportStructures([await zip(files)], '1.21.1');
  const text = warnings.join(' | ');
  check(name, (wanted ? wanted.test(text) : text === '') && isShown === kinds.includes('my:thing'), text);
}

const noise = { 'data/a/worldgen/noise/b.json': { firstOctave: 0, amplitudes: [1] } };
const meta = pack => ({ 'pack.mcmeta': { pack: { description: '', ...pack } } });
const fabric = (depends, files = noise) => [{ 'fabric.mod.json': { name: 'Test', depends }, 'a/B.class': '', ...files }, 'test.jar'];
/** Name, version, files, what the pack has to say, whether it needs program code. */
const PACKS = [
  ['pack for this version', '1.21.1', [{ ...meta({ pack_format: 48 }), ...noise }], null],
  ['pack for 1.21.4', '1.21.1', [{ ...meta({ pack_format: 61 }), ...noise }], /another Minecraft version \(data pack format 61\)/],
  ['pack for 1.20 to 26.2', '26.2', [{ ...meta({ pack_format: 15, supported_formats: { min_inclusive: 15, max_inclusive: 107 } }), ...noise }], null],
  ['pack for 1.21 shown with 26.2', '26.2', [{ ...meta({ pack_format: 48, supported_formats: [41, 48] }), ...noise }], /formats 41 to 48/],
  ['pack with new format fields', '26.2', [{ ...meta({ min_format: [101, 1], max_format: 107 }), ...noise }], null],
  ['resource pack for another version', '1.21.1', [{ ...meta({ pack_format: 9 }), 'assets/minecraft/textures/block/stone.png': '' }], null],
  ['invalid JSON', '1.21.1', [{ 'data/a/worldgen/noise/b.json': '{' }], /invalid JSON/],
  ['conditions', '1.21.1', [{ 'data/a/worldgen/noise/b.json': { 'fabric:load_conditions': [], firstOctave: 0, amplitudes: [1] } }], /1 terrain file only counts under conditions/],
  ['overlays that depend on mods', '1.21.1', [{ 'pack.mcmeta': { pack: { pack_format: 48 }, 'fabric:overlays': { entries: [{ directory: 'extra' }] } }, ...noise }], /depend on other mods or on settings: extra/],
  ['world type', '1.21.1', [{ 'data/a/worldgen/world_preset/big.json': { dimensions: { 'minecraft:overworld': { generator: { type: 'minecraft:noise' } } } } }], /world types are not shown, only the default one: a:big/],
  ['several packs in one file', '1.21.1', [{ 'one/pack.mcmeta': '{"pack":{"pack_format":48}}', 'three/pack.mcmeta': '{"pack":{"pack_format":48}}', 'pack.mcmeta': '{"pack":{"pack_format":48}}', ...noise }], /Holds several packs.*one, three/],
  ['changes through a library', '1.21.1', [{ 'data/a/lithostitched/worldgen_modifier/b.json': { type: 'lithostitched:add_surface_rule' }, ...noise }], /lithostitched:add_surface_rule/, true],
  ['harmless changes through a library', '1.21.1', [{ 'data/a/lithostitched/worldgen_modifier/b.json': { type: 'lithostitched:add_features' }, ...noise }], null],
  ['mod for this version', '1.21.1', fabric({ minecraft: '~1.21.1' }), null],
  ['mod for 1.20.1', '1.21.1', fabric({ minecraft: ['1.20.1'] }), /another Minecraft version \(1\.20\.1\)/],
  ['mod with TerraBlender', '1.21.1', fabric({ minecraft: '1.21.x', terrablender: '*' }, { ...noise, 'data/a/worldgen/biome/c.json': {} }), /through TerraBlender/, true],
  ['mod with its own generator', '1.21.1', fabric({ minecraft: '1.21.1' }, { 'data/minecraft/dimension/overworld.json': { generator: { type: 'mymod:gen' } } }), /program code of its own \(mymod:gen\)/, true],
];
for (const [name, version, [files, fileName], wanted, needsCode = false] of PACKS) {
  const [pack] = (await report([await zip(files, fileName)], version, 'minecraft:the_end')).packs;
  const text = [...pack.warnings, ...pack.codeWarnings].filter(line => !line.startsWith('No terrain files')).join(' | ');
  check(name, (wanted ? wanted.test(text) : text === '') && pack.needsCode === needsCode, text);
}

for (const [requirement, version, wanted] of [
  ['~1.21.1', '1.21.1', true], ['~1.21', '1.21.1', true], ['~1.21.1', '26.2', false], ['1.21', '1.21.1', false], ['1.21.x', '1.21.1', true], ['>=1.20.5-beta.1', '26.2', true],
  ['>=1.21 <1.21.2-', '1.21.1', true], ['>=1.21.2', '1.21.1', false], ['^1.20', '1.21.1', true], ['1.20.1 || 1.21.1', '1.21.1', true], ['*', '26.2', true], ['[1.21,1.22)', '1.21.1', true],
  ['[1.21.1]', '1.21.1', true], ['[1.20.1,1.21)', '1.21.1', false], ['(,1.21.1]', '26.2', false], ['[1.21.1,)', '26.2', true], ['${minecraft_range}', '1.21.1', null],
]) check(`"${requirement}" with ${version}`, accepts(requirement, version) === wanted, String(accepts(requirement, version)));

for (const file of process.argv.slice(2)) {
  const from = new File([fs.readFileSync(file)], path.basename(file));
  const own = await readDatapack(from);
  const version = own.madeFor ?? '1.21.1';
  const { packs: [pack], dimensions } = await report([from], version);
  console.log(`\n${pack.name} (${version}${pack.needsCode ? ', needs program code' : ''})`);
  for (const line of [...pack.warnings, ...pack.codeWarnings]) console.log(`  ${line}`);
  for (const [id, said] of Object.entries(dimensions)) console.log(`  ${id}: ${said.join(' | ') || 'nothing to report'}`);
}
console.log(`\n${failures === 0 ? 'All as expected' : `${failures} failed`}`);
await server.close();
process.exit(failures === 0 ? 0 : 1);
