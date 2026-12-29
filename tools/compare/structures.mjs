/**
 * Compares structures with those that Minecraft's own server planned, see structure-reference.mjs.
 * Usage: node tools/compare/structures.mjs [part of a world's name] [--list]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { STRUCTURE_SETS, WORK } from './plan.mjs';

const args = process.argv.slice(2);
const isListing = args.includes('--list');
const wanted = args.find(arg => !arg.startsWith('--')) ?? '';

const server = await createServer({ configFile: false, root: path.join(import.meta.dirname, '../..'), logLevel: 'error', server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' });
const load = name => server.ssrLoadModule(`/src/worldgen/${name}.ts`);
const [{ loadVanilla }, { readDatapack, mergeRegistries }, { resolveDimension }, { createGenerator }, { loadStructures }, { StructureFinder }] =
  await Promise.all(['vanilla', 'datapack', 'dimension', 'generator', 'structureData', 'structures'].map(load));

const worlds = {};
async function worldOf(set) {
  const { version, pack } = STRUCTURE_SETS[set];
  const packs = [];
  if (pack) packs.push((await readDatapack(new File([fs.readFileSync(path.join(WORK, 'packs', pack))], pack))).forVersion(version));
  const vanilla = await loadVanilla(version, () => {});
  const started = performance.now();
  const data = await loadStructures(version, packs);
  console.log(`${set}: ${Object.keys(data.structures).length} structures in ${Object.keys(data.sets).length} sets, read in ${Math.round(performance.now() - started)} ms, ${Math.round(JSON.stringify(data).length / 1000)} KB`);
  return { version, vanilla, registries: mergeRegistries(vanilla, packs), data };
}

const totals = {};
const count = (set, id, key, amount = 1) => {
  const of = ((totals[set] ??= {})[id] ??= { right: 0, missing: 0, extra: 0, searches: 0, wrongSearches: 0 });
  of[key] += amount;
};

const files = fs.readdirSync(path.join(WORK, 'reference')).filter(name => name.startsWith('structures-') && name.endsWith('.json') && name.includes(wanted));
for (const file of files) {
  const set = Object.keys(STRUCTURE_SETS).filter(name => file.startsWith(`${name}_`))[0];
  const reference = JSON.parse(fs.readFileSync(path.join(WORK, 'reference', file), 'utf8'));
  const { version, vanilla, registries, data } = (worlds[set] ??= await worldOf(set));
  for (const [dimension, { planned, starts }] of Object.entries(reference.dimensions)) {
    const config = resolveDimension(registries, dimension, vanilla, version);
    const seed = BigInt(reference.seed);
    const generator = createGenerator(config, seed);
    let started = performance.now();
    const finder = new StructureFinder(config, generator, data, seed);
    if (finder.warnings.length > 0) console.log(`  ${dimension}: ${finder.warnings.join(' | ')}`);
    const inside = new Set(planned.map(chunk => chunk.join()));
    // Only parts around planned chunks, as they lie far apart.
    const PART = 32;
    const parts = new Set(planned.map(([x, z]) => `${Math.floor(x / PART)},${Math.floor(z / PART)}`));
    const found = [...parts].flatMap(part => { const [px, pz] = part.split(',').map(n => n * PART); return finder.find(px, pz, px + PART - 1, pz + PART - 1); });
    const time = performance.now() - started;
    const key = ({ id, x, z }) => `${id} ${x} ${z}`;
    const real = new Map(starts.map(start => [key(start), start]));
    const ours = new Map(found.filter(({ chunkX, chunkZ }) => inside.has(`${chunkX},${chunkZ}`)).map(start => [key({ id: start.id, x: start.chunkX, z: start.chunkZ }), start]));
    let differences = 0;
    for (const [name, start] of real) {
      const isRight = ours.has(name);
      count(set, start.id, isRight ? 'right' : 'missing');
      if (!isRight) { differences += 1; if (isListing) console.log(`    missing ${name} (block ${start.x * 16} ${start.z * 16}, lowest Y ${Math.min(...start.pieces.map(box => box[1]))})`); }
    }
    for (const [name, start] of ours) if (!real.has(name)) { differences += 1; count(set, start.id, 'extra'); if (isListing) console.log(`    extra ${name} at ${start.at}`); }
    console.log(`  ${file.slice(0, -5)} ${dimension}: ${real.size} structures in ${planned.length} chunks, ${differences} differences, ${Math.round(time)} ms for ${parts.size * PART * PART} chunks (${found.length} structures)`);

    // Searches reach far away.
    started = performance.now();
    let searches = 0;
    for (const { id, dimension: where, from, found: at } of reference.searches) {
      if (where !== dimension) continue;
      const setId = Object.keys(data.sets).find(name => data.sets[name].structures.some(({ structure }) => structure === id));
      const only = new Set([setId]);
      const [fromX, fromZ] = from.map(n => n >> 4);
      const offset = data.sets[setId].placement.locate_offset ?? [0, 0, 0];
      searches += 1;
      count(set, id, 'searches');
      let isRight = true;
      let mine = null;
      if (at) {
        const chunk = [(at[0] - offset[0]) >> 4, (at[1] - offset[2]) >> 4];
        mine = finder.find(...chunk, ...chunk, only).find(start => start.id === id) ?? null;
        isRight = mine !== null;
        const spacing = data.sets[setId].placement.spacing;
        if (isRight && spacing) {
          // Nothing may be in the regions that Minecraft searched before.
          const ring = Math.max(...[0, 1].map(axis => Math.abs(Math.floor(chunk[axis] / spacing) - Math.floor([fromX, fromZ][axis] / spacing))));
          if (ring > 0) {
            const [rx, rz] = [fromX, fromZ].map(n => Math.floor(n / spacing));
            const nearer = finder.find((rx - ring + 1) * spacing, (rz - ring + 1) * spacing, (rx + ring) * spacing - 1, (rz + ring) * spacing - 1, only).filter(start => start.id === id);
            if (nearer.length > 0) { isRight = false; mine = nearer[0]; }
          }
        }
      }
      if (!isRight) { count(set, id, 'wrongSearches'); if (isListing) console.log(`    search ${id} from ${from}: Minecraft ${at}, here ${mine ? [mine.chunkX * 16, mine.chunkZ * 16] : 'nothing there'}`); }
    }
    if (isListing) console.log(`    ${searches} searches in ${Math.round(performance.now() - started)} ms`);
  }
}

for (const [set, structures] of Object.entries(totals)) {
  console.log(`\n${set}`);
  console.table(Object.fromEntries(Object.entries(structures).sort(([a], [b]) => a.localeCompare(b)).map(([id, row]) => [id.replace('minecraft:', ''), row])));
}
fs.writeFileSync(path.join(WORK, 'structures-result.json'), JSON.stringify(totals, null, 1));
await server.close();
process.exit(0);
