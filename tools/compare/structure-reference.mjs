/**
 * Lets Minecraft's own server plan the structures of small test worlds and saves them for structures.mjs.
 * Usage: node tools/compare/structure-reference.mjs [part of a world's name]
 */
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { ORIGINS, SEEDS, SMALL_GRIDS, STRUCTURE_GRIDS, STRUCTURE_SETS, worldName } from './plan.mjs';
import { forget, readChunk } from './region.mjs';
import './structure-pack.mjs';
import { copyServer, inParallel, inWork, regionFolder, runServer, unpackServer } from './server.mjs';

const chunksOf = ({ at, side, spacing }) => Array.from({ length: side * side }, (_, i) => [0, 1].map(axis =>
  at[axis] + ((axis ? Math.floor(i / side) : i % side) - Math.floor(side / 2)) * spacing));

/** Ids of the structures that sets refer to. */
async function listStructures(files) {
  const ids = new Set();
  for (const file of files) {
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    for (const name of Object.keys(zip.files)) {
      if (!/^data\/[^/]+\/worldgen\/structure_set\/.+\.json$/.test(name)) continue;
      for (const { structure } of JSON.parse(await zip.files[name].async('string')).structures) ids.add(structure);
    }
  }
  return [...ids];
}

const dimensionOf = id => (/fortress|bastion|nether/.test(id) ? 'minecraft:the_nether' : /end_/.test(id) ? 'minecraft:the_end' : 'minecraft:overworld');

/** Chunks that Minecraft has planned structures for, and the structures that start in them. */
function extract(folder) {
  const planned = [];
  const starts = [];
  for (const file of fs.readdirSync(folder)) {
    const [, rx, rz] = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(file) ?? [];
    if (rx === undefined) continue;
    for (let i = 0; i < 1024; i += 1) {
      const chunk = readChunk(folder, rx * 32 + (i % 32), rz * 32 + (i >> 5));
      if (!chunk || chunk.Status === 'minecraft:empty') continue;
      planned.push([chunk.xPos, chunk.zPos]);
      for (const [id, { id: own, Children = [] }] of Object.entries(chunk.structures?.starts ?? {})) {
        if (own === 'INVALID') continue;
        starts.push({ id, x: chunk.xPos, z: chunk.zPos, pieces: Children.map(({ BB }) => BB) });
      }
    }
    forget();
  }
  return { planned, starts };
}

async function makeWorld([set, seed]) {
  const { version, pack, isSmall, noAquifers } = STRUCTURE_SETS[set];
  const grids = isSmall ? SMALL_GRIDS : STRUCTURE_GRIDS;
  const name = worldName(set, seed);
  const target = inWork('reference', `${name}.json`);
  if (fs.existsSync(target)) return;
  const started = Date.now();
  const port = 25700 + Object.keys(STRUCTURE_SETS).indexOf(set) * 10 + SEEDS.indexOf(seed);
  const server = copyServer(version);
  const ids = await listStructures([path.join(server.folder, 'server.jar'), pack && inWork('packs', pack)].filter(Boolean));
  const searches = isSmall ? [] : ids.flatMap(id => ORIGINS.map(from => ({ id, dimension: dimensionOf(id), from, found: null })));
  const result = { version, pack, seed, searches, dimensions: {} };
  const ANSWER = /(?:The nearest \S+ is at \[(-?\d+), \S+, (-?\d+)\]|Could not find a structure).*/g;
  await runServer({ name, version, seed, port, pack, noAquifers, structures: true }, async ({ say, waitFor, save, world }) => {
    for (const { id, dimension, from: [x, z] } of searches) say(`execute in ${dimension} positioned ${x} 64 ${z} run locate structure ${id}`);
    const answers = await waitFor(log => { const all = [...log.matchAll(ANSWER)]; return all.length >= searches.length && all; }, 'searches');
    searches.forEach((search, i) => { if (answers[i][1] !== undefined) search.found = [Number(answers[i][1]), Number(answers[i][2])]; });
    result.searchSeconds = Math.round((Date.now() - started) / 1000);
    const wanted = Object.entries(grids).flatMap(([dimension, places]) => places.flatMap(chunksOf).map(chunk => ({ dimension, chunk })));
    for (const { dimension, chunk: [x, z] } of wanted) say(`execute in ${dimension} run forceload add ${x * 16} ${z * 16}`);
    do {
      await new Promise(resolve => setTimeout(resolve, 4000));
      await save();
      forget();
    } while (!wanted.every(({ dimension, chunk }) => readChunk(regionFolder(world, version, dimension), ...chunk)?.Status === 'minecraft:full'));
    result.world = world;
  });
  forget();
  for (const dimension of Object.keys(grids)) result.dimensions[dimension] = extract(regionFolder(result.world, version, dimension));
  delete result.world;
  fs.writeFileSync(target, JSON.stringify(result));
  console.log(`${name}: ${Object.values(result.dimensions).map(({ planned, starts }) => `${starts.length} structures in ${planned.length} chunks`).join(', ')}, ${searches.filter(({ found }) => found).length} of ${searches.length} searches successful, ${Math.round((Date.now() - started) / 1000)} s`);
}

const wanted = process.argv[2] ?? '';
const jobs = Object.keys(STRUCTURE_SETS).flatMap(set => SEEDS.map(seed => [set, seed])).filter(([set, seed]) => worldName(set, seed).includes(wanted));
for (const version of new Set(jobs.map(([set]) => STRUCTURE_SETS[set].version))) {
  await unpackServer(version);
  copyServer(version);
}
await inParallel(jobs, 3, makeWorld);
