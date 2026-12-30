/**
 * Compares the pieces of structures with those that Minecraft's own server planned, see structure-reference.mjs.
 * Usage: node tools/compare/buildings.mjs [part of a world's name] [--list]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { STRUCTURE_SETS, WORK } from './plan.mjs';

const args = process.argv.slice(2);
const isListing = args.includes('--list');
const wanted = args.find(arg => !arg.startsWith('--')) ?? '';

const server = await createServer({ configFile: false, root: path.join(import.meta.dirname, '../..'), logLevel: 'error', server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' });
const load = name => server.ssrLoadModule(`/src/${name}.ts`);
const [{ loadVanilla }, { readDatapack, mergeRegistries }, { resolveDimension }, { createGenerator }, { loadStructures, structureFiles }, { StructureFinder }] =
  await Promise.all(['vanilla', 'datapack', 'dimension', 'generator', 'structureData', 'structures'].map(name => load(`worldgen/${name}`)));
const [{ Library }, { assemble, isAssembled, prepare }, { hasModel, makeModel }] = await Promise.all(['Library', 'assemble', 'models'].map(name => load(`buildings/${name}`)));

const totals = {};
const worlds = {};
for (const file of fs.readdirSync(path.join(WORK, 'reference')).filter(name => /^structures-.*\d\.json$/.test(name) && name.includes(wanted))) {
  const set = Object.keys(STRUCTURE_SETS).find(name => file.startsWith(`${name}_`));
  const { version, pack } = STRUCTURE_SETS[set];
  const reference = JSON.parse(fs.readFileSync(path.join(WORK, 'reference', file), 'utf8'));
  worlds[set] ??= await (async () => {
    const packs = pack ? [(await readDatapack(new File([fs.readFileSync(path.join(WORK, 'packs', pack))], pack))).forVersion(version)] : [];
    const vanilla = await loadVanilla(version, () => {});
    const files = await structureFiles(version, packs);
    return { vanilla, registries: mergeRegistries(vanilla, packs), data: await loadStructures(version, packs, files), library: new Library(async name => await files.get(name)?.at(-1)?.() ?? null) };
  })();
  const { vanilla, registries, data, library } = worlds[set];
  const seed = BigInt(reference.seed);
  for (const [dimension, { starts }] of Object.entries(reference.dimensions)) {
    const config = resolveDimension(registries, dimension, vanilla, version);
    const finder = new StructureFinder(config, createGenerator(config, seed), data, seed);
    const ground = { config, seed, heightAt: (x, z, withFluid) => finder.heightAt(x, z, withFluid), roughHeightAt: (x, z, withFluid) => finder.heightAt(x, z, withFluid) };
    for (const { id, x, z, pieces } of starts) {
      const type = data.structures[id].type.replace('minecraft:', '');
      const of = ((totals[set] ??= {})[id] ??= { right: 0, wrong: 0, milliseconds: 0 });
      if (!isAssembled(type) && !hasModel(type)) { of.notMade = (of.notMade ?? 0) + 1; continue; }
      await prepare(library, type, data.structures[id]);
      const started = performance.now();
      const start = finder.begin({ id, chunkX: x, chunkZ: z });
      const made = start ? (isAssembled(type) ? assemble(library, ground, start, x, z) : makeModel(start, ground, x, z)).boxes : [];
      of.milliseconds = Math.round(Math.max(of.milliseconds, performance.now() - started));
      // Some pieces only get their height when they are built.
      const isFlat = type === 'igloo' || type === 'shipwreck' || type === 'ocean_ruin' || type === 'desert_pyramid' || type === 'jungle_temple' || type === 'swamp_hut' || type === 'buried_treasure';
      const list = boxes => boxes.map(box => (isFlat ? [box[0], box[2], box[3], box[5]] : box).join()).sort();
      const [ours, theirs] = [list(made), list(pieces)];
      const isRight = ours.join(' ') === theirs.join(' ');
      of[isRight ? 'right' : 'wrong'] += 1;
      if (!isRight && isListing) {
        const at = theirs.findIndex(box => !ours.includes(box));
        console.log(`${file} ${id} ${x} ${z}: ${made.length} pieces, Minecraft ${pieces.length}, shared ${theirs.filter(box => ours.includes(box)).length}; first missing ${theirs[at]}; first own ${ours.find(box => !theirs.includes(box))}`);
      }
    }
  }
}
for (const [set, rows] of Object.entries(totals)) {
  console.log(`\n${set}`);
  console.table(Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.localeCompare(b)).map(([id, row]) => [id.replace('minecraft:', ''), row])));
}
await server.close();
process.exit(0);
