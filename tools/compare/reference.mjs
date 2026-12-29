/**
 * Lets Minecraft's own server make small test worlds, and saves what it made for compare.mjs.
 * Copies the servers that the program has installed; the originals are only read.
 * Usage: node tools/compare/reference.mjs [part of a world's name]
 */
import fs from 'node:fs';
import path from 'node:path';
import { cellFinder } from './zoom.mjs';
import { placeName, SEEDS, SETS, SIDE, worldName } from './plan.mjs';
import { forget, readChunk, unpack } from './region.mjs';
import { copyServer, inParallel, inWork, regionFolder, runServer, unpackServer } from './server.mjs';

const isFluidOrAir = name => /^minecraft:(air|cave_air|void_air|water|lava|bubble_column)$/.test(name);

const chunksOf = ([x, z]) => Array.from({ length: (SIDE / 16) ** 2 }, (_, i) => [x / 16 + (i % (SIDE / 16)), z / 16 + Math.floor(i / (SIDE / 16))]);

/** Writes solid blocks (a bit each, see BlockBits) and biomes (per 4 × 4 × 4 blocks) of a square. */
function extract(folder, place, target, seed) {
  const cellOf = cellFinder(seed);
  let odd = 0;
  let minSection = Infinity;
  let maxSection = -Infinity;
  const chunks = chunksOf(place).map(([cx, cz]) => {
    const chunk = readChunk(folder, cx, cz);
    if (!chunk || chunk.Status !== 'minecraft:full') throw new Error(`Chunk ${cx}, ${cz} is not finished`);
    const sections = chunk.sections.filter(section => section.block_states && section.biomes);
    for (const { Y } of sections) {
      minSection = Math.min(minSection, Y);
      maxSection = Math.max(maxSection, Y);
    }
    return { cx, cz, sections };
  });
  const height = (maxSection - minSection + 1) * 16;
  const stride = height / 32;
  const solid = new Uint32Array(SIDE * SIDE * Math.ceil(stride));
  const words = Math.ceil(stride);
  const quarts = SIDE / 4;
  const biomes = new Uint16Array(quarts * quarts * (height / 4));
  const names = [];
  const tops = new Uint16Array(SIDE * SIDE);
  const topY = new Int32Array(SIDE * SIDE).fill(-1);
  const blocks = [];
  const indexIn = (list, name) => (list.includes(name) ? list.indexOf(name) : list.push(name) - 1);
  for (const { cx, cz, sections } of chunks) {
    const x0 = cx * 16 - place[0];
    const z0 = cz * 16 - place[1];
    for (const { Y, block_states: states, biomes: climate } of sections) {
      const y0 = (Y - minSection) * 16;
      // Since 26.3 the name is called "id", or stands alone.
      const inPalette = states.palette.map(state => state.Name ?? state.id ?? state);
      const isSolid = inPalette.map(name => !isFluidOrAir(name));
      const ids = inPalette.map(name => indexIn(blocks, name));
      if (isSolid.some(Boolean)) {
        unpack(states, 4096, 4, (i, entry) => {
          if (!isSolid[entry]) return;
          const y = y0 + (i >> 8);
          const column = (z0 + ((i >> 4) & 15)) * SIDE + x0 + (i & 15);
          solid[column * words + (y >> 5)] |= 1 << (y & 31);
          if (y > topY[column]) {
            topY[column] = y;
            tops[column] = ids[entry];
          }
        });
      }
      const own = climate.palette.map(name => indexIn(names, name));
      if (climate.data && climate.data.length / 2 >= 64) {
        // One for every block. Cells at the edges of the section have most of their blocks in here, too.
        const seen = new Map();
        unpack(climate, 4096, 1, (i, entry) => {
          const [qx, qy, qz] = cellOf(cx * 16 + (i & 15), Y * 16 + (i >> 8), cz * 16 + ((i >> 4) & 15));
          if (qx >> 2 !== cx || qy >> 2 !== Y || qz >> 2 !== cz) return;
          const index = ((y0 / 4 + (qy & 3)) * quarts + z0 / 4 + (qz & 3)) * quarts + x0 / 4 + (qx & 3);
          if (seen.has(index) && seen.get(index) !== entry) odd += 1;
          seen.set(index, entry);
          biomes[index] = own[entry];
        });
        odd += 64 - seen.size;
        continue;
      }
      unpack(climate, 64, 1, (i, entry) => {
        biomes[((y0 / 4 + (i >> 4)) * quarts + z0 / 4 + ((i >> 2) & 3)) * quarts + x0 / 4 + (i & 3)] = own[entry];
      });
    }
  }
  if (odd > 0) console.log(`${path.basename(target)}: ${odd} biomes do not fit together`);
  fs.writeFileSync(`${target}.json`, JSON.stringify({ minY: minSection * 16, height, biomes: names, blocks }));
  fs.writeFileSync(`${target}.bin`, Buffer.concat([solid, biomes, tops].map(array => Buffer.from(array.buffer))));
}

async function makeWorld([set, seed]) {
  const { version, pack, places, noAquifers } = SETS[set];
  const name = worldName(set, seed);
  const done = inWork('reference', name, 'done');
  if (fs.existsSync(done)) return;
  const started = Date.now();
  const port = 25600 + Object.keys(SETS).indexOf(set) * 10 + SEEDS.indexOf(seed);
  const squares = Object.entries(places).flatMap(([dimension, list]) => list.map(place => ({ dimension, place })));
  let folder = '';
  const log = await runServer({ name, version, seed, port, pack, noAquifers, structures: false }, async ({ say, save, world }) => {
    folder = world;
    for (const { dimension, place: [x, z] } of squares) say(`execute in ${dimension} run forceload add ${x} ${z} ${x + SIDE - 1} ${z + SIDE - 1}`);
    const isFinished = ({ dimension, place }) => chunksOf(place).every(([cx, cz]) => readChunk(regionFolder(world, version, dimension), cx, cz)?.Status === 'minecraft:full');
    do {
      await new Promise(resolve => setTimeout(resolve, 5000));
      await save();
      forget();
    } while (!squares.every(isFinished));
  });
  forget();
  fs.mkdirSync(path.dirname(done), { recursive: true });
  for (const { dimension, place } of squares) extract(regionFolder(folder, version, dimension), place, inWork('reference', name, placeName(dimension, place)), seed);
  forget();
  fs.writeFileSync(done, '');
  const enabled = /\d+ data packs? \S*\s?enabled.*|There (?:are|is) \d+ data pack.*/.exec(log)?.[0];
  console.log(`${name}: ${squares.length * 256} chunks in ${Math.round((Date.now() - started) / 1000)} s. ${enabled ?? ''}`);
}

const wanted = process.argv[2] ?? '';
const jobs = Object.keys(SETS).flatMap(set => SEEDS.map(seed => [set, seed])).filter(([set, seed]) => worldName(set, seed).includes(wanted));
for (const version of new Set(jobs.map(([set]) => SETS[set].version))) {
  await unpackServer(version);
  copyServer(version);
}
await inParallel(jobs, 3, makeWorld);
