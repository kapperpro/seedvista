/** Finds worlds saved by Minecraft on this computer, and shows them as they are. Nothing in them is ever changed. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { Nbt } from './nbt.mjs';

/** Columns of a tile a side, with a border of one, as in bridge/. */
const SIZE = 66;
const THREADS = Math.max(2, Math.min(8, os.availableParallelism() - 2));
/** The first version that saves chunks the way they are read here: 1.18. */
const FIRST_VERSION = 2860;
/** How many chunks of a dimension to look at before showing it. */
const SURVEYED = 6000;

/** What is known of Minecraft's own dimensions. */
const DIMENSIONS = {
  'minecraft:overworld': { minY: -64, height: 384, seaLevel: 63, hasCeiling: false, fluid: 'water' },
  'minecraft:the_nether': { minY: 0, height: 128, seaLevel: 32, hasCeiling: true, fluid: 'lava' },
  'minecraft:the_end': { minY: 0, height: 256, seaLevel: 0, hasCeiling: false, fluid: 'none' },
};

/** Biomes a world may have beyond those found at first. */
const BIOMES = `badlands bamboo_jungle basalt_deltas beach birch_forest cherry_grove cold_ocean crimson_forest dark_forest deep_cold_ocean
  deep_dark deep_frozen_ocean deep_lukewarm_ocean deep_ocean desert dripstone_caves end_barrens end_highlands end_midlands eroded_badlands
  flower_forest forest frozen_ocean frozen_peaks frozen_river grove ice_spikes jagged_peaks jungle lukewarm_ocean lush_caves mangrove_swamp
  meadow mushroom_fields nether_wastes ocean old_growth_birch_forest old_growth_pine_taiga old_growth_spruce_taiga pale_garden plains river
  savanna savanna_plateau small_end_islands snowy_beach snowy_plains snowy_slopes snowy_taiga soul_sand_valley sparse_jungle stony_peaks
  stony_shore sunflower_plains swamp taiga the_end the_void warm_ocean warped_forest windswept_forest windswept_gravelly_hills
  windswept_hills windswept_savanna wooded_badlands`.split(/\s+/).map(name => `minecraft:${name}`);

// ---- finding worlds -------------------------------------------------------------------------------------------------

const list = folder => {
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(folder, entry.name));
  } catch {
    return [];
  }
};

/** Folders with worlds of the launchers on this computer. */
function saveFolders() {
  const { APPDATA = '' } = process.env;
  return [
    { folder: path.join(APPDATA, '.minecraft', 'saves'), place: 'Minecraft' },
    ...list(path.join(APPDATA, 'ModrinthApp', 'profiles')).map(profile => ({ folder: path.join(profile, 'saves'), place: path.basename(profile) })),
    ...list(path.join(APPDATA, 'PrismLauncher', 'instances')).flatMap(instance =>
      ['.minecraft', 'minecraft'].map(inner => ({ folder: path.join(instance, inner, 'saves'), place: path.basename(instance) }))),
    ...list(path.join(os.homedir(), 'curseforge', 'minecraft', 'Instances')).map(instance => ({ folder: path.join(instance, 'saves'), place: path.basename(instance) })),
  ];
}

const readNbt = file => new Nbt(gunzipSync(fs.readFileSync(file))).read();
const numbersIn = value => (Buffer.isBuffer(value) ? Array.from({ length: value.length / 4 }, (_, i) => value.readInt32BE(i * 4)) : value);

function describe(folder) {
  const data = readNbt(path.join(folder, 'level.dat')).Data;
  if (!data) throw new Error('This is not a Minecraft world');
  let seed = data.WorldGenSettings?.seed ?? data.RandomSeed;
  if (seed === undefined) {
    // Newer versions keep it in a file of its own.
    try {
      seed = readNbt(path.join(folder, 'data', 'minecraft', 'world_gen_settings.dat')).data?.seed;
    } catch {
      // Then it is unknown.
    }
  }
  const isHome = dimension => dimension === undefined || dimension === 'minecraft:overworld' || dimension === 0;
  const spawn = numbersIn(data.spawn?.pos) ?? [data.SpawnX, data.SpawnY, data.SpawnZ];
  const player = data.Player && isHome(data.Player.Dimension) ? data.Player.Pos : null;
  const [x, , z] = player ?? (isHome(data.spawn?.dimension) ? spawn : []);
  return {
    path: folder, name: data.LevelName || path.basename(folder), version: data.Version?.Name ?? null, dataVersion: data.DataVersion ?? 0,
    lastPlayed: Number(data.LastPlayed ?? 0), seed: seed === undefined ? null : String(seed), x: Math.floor(x ?? 0), z: Math.floor(z ?? 0),
  };
}

/** All worlds of the launchers, the last played first. */
export function findWorlds() {
  return saveFolders().flatMap(({ folder, place }) => list(folder).flatMap(world => {
    try {
      const { path: at, name, version, lastPlayed, dataVersion } = describe(world);
      return [{ path: at, name, version, lastPlayed, place, isTooOld: dataVersion < FIRST_VERSION }];
    } catch {
      return [];
    }
  })).sort((a, b) => b.lastPlayed - a.lastPlayed);
}

/** Dimensions of a world, and where their chunks are. */
function dimensionsOf(folder) {
  const found = new Map();
  const add = (id, at) => {
    try {
      const regions = fs.readdirSync(at).filter(name => /^r\.-?\d+\.-?\d+\.mca$/.test(name));
      const files = regions.map(name => ({ name, stat: fs.statSync(path.join(at, name)) })).filter(({ stat }) => stat.size > 8192);
      if (files.length > 0 && !found.has(id)) found.set(id, { folder: at, files });
    } catch {
      // Nobody has been there.
    }
  };
  for (const namespace of list(path.join(folder, 'dimensions'))) {
    const walk = (at, depth) => {
      if (fs.existsSync(path.join(at, 'region'))) add(`${path.basename(namespace)}:${path.relative(namespace, at).replaceAll('\\', '/')}`, path.join(at, 'region'));
      else if (depth < 4) list(at).forEach(inner => walk(inner, depth + 1));
    };
    list(namespace).forEach(at => walk(at, 0));
  }
  add('minecraft:overworld', path.join(folder, 'region'));
  add('minecraft:the_nether', path.join(folder, 'DIM-1', 'region'));
  add('minecraft:the_end', path.join(folder, 'DIM1', 'region'));
  const rank = id => Object.keys(DIMENSIONS).indexOf(id) + 1 || 9;
  return [...found].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1));
}

// ---- threads --------------------------------------------------------------------------------------------------------

let workers = null;
let lastId = 0;
const waiting = new Map();

function ask(index, kind, job) {
  workers ??= Array.from({ length: THREADS }, (_, i) => {
    const worker = new Worker(new URL('./worldReader.mjs', import.meta.url), { workerData: { index: i, count: THREADS } });
    worker.on('message', ({ id, result, error }) => {
      const answer = waiting.get(id);
      waiting.delete(id);
      if (error) answer?.reject(new Error(error));
      else answer?.resolve(result);
    });
    worker.on('error', error => {
      for (const { reject } of waiting.values()) reject(error);
      waiting.clear();
      workers = null;
    });
    // They must not keep the program from ending.
    worker.unref();
    return worker;
  });
  return new Promise((resolve, reject) => {
    lastId += 1;
    waiting.set(lastId, { resolve, reject });
    workers[index].postMessage({ id: lastId, kind, job });
  });
}

/** Chunks from all over a dimension, those near a point first. */
function pickChunks(files, folder, x, z) {
  const all = [];
  const near = files.map(({ name }) => {
    const [, rx, rz] = name.split('.').map(Number);
    return { name, rx, rz, distance: Math.hypot(rx * 512 + 256 - x, rz * 512 + 256 - z) };
  }).sort((a, b) => a.distance - b.distance).slice(0, 2000);
  const each = Math.max(8, Math.ceil(SURVEYED / near.length));
  for (const { name, rx, rz } of near) {
    const table = Buffer.alloc(4096);
    const handle = fs.openSync(path.join(folder, name), 'r');
    try {
      fs.readSync(handle, table, 0, 4096, 0);
    } finally {
      fs.closeSync(handle);
    }
    const places = Array.from({ length: 1024 }, (_, i) => i).filter(i => table.readUInt32BE(i * 4) !== 0);
    const step = Math.max(1, places.length / each);
    for (let i = 0; i < places.length; i += step) {
      const at = places[Math.floor(i)];
      all.push([rx * 32 + (at & 31), rz * 32 + (at >> 5)]);
    }
    if (all.length >= SURVEYED) break;
  }
  return all;
}

const most = counts => Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];

async function survey(id, { folder, files }, x, z) {
  const chunks = pickChunks(files, folder, x, z);
  const share = Math.ceil(chunks.length / THREADS);
  const parts = await Promise.all(Array.from({ length: THREADS }, (_, i) => ask(i, 'survey', { folder, chunks: chunks.slice(i * share, (i + 1) * share) })));
  const sum = key => parts.reduce((total, part) => total + part[key], 0);
  const merge = key => {
    const all = {};
    for (const part of parts) for (const [name, count] of Object.entries(part[key])) all[name] = (all[name] ?? 0) + count;
    return all;
  };
  const count = sum('count');
  if (count === 0) return null;
  const known = DIMENSIONS[id];
  const minY = Math.min(...parts.map(part => part.low));
  const maxY = Math.max(...parts.map(part => part.high));
  const fluid = most(merge('fluids'));
  const [name, y] = fluid?.split(' ') ?? ['none', minY];
  const isOpen = sum('open') > count / 10;
  const shape = known ? { ...known, ...(!known.hasCeiling && { minY: Math.min(minY, known.minY), height: Math.max(maxY, known.minY + known.height) - Math.min(minY, known.minY) }) } : {
    minY, height: maxY - minY, seaLevel: Number(y), hasCeiling: sum('roofs') > count / 2,
    fluid: isOpen || !fluid ? 'none' : name === 'minecraft:lava' ? 'lava' : 'water',
  };
  const xs = files.map(file => Number(file.name.split('.')[1]));
  const zs = files.map(file => Number(file.name.split('.')[2]));
  return {
    id, ...shape, folder, blocks: Object.keys(merge('blocks')).sort(),
    biomes: [...new Set([...parts.flatMap(part => part.biomes).sort(), ...BIOMES])],
    // Changes whenever Minecraft saves something in this dimension.
    version: createHash('sha1').update(JSON.stringify([folder, files.map(file => [file.name, file.stat.size, file.stat.mtimeMs])])).digest('hex'),
    middle: [Math.round((Math.min(...xs) + Math.max(...xs) + 1) * 256), Math.round((Math.min(...zs) + Math.max(...zs) + 1) * 256)],
  };
}

// ---- the open world -------------------------------------------------------------------------------------------------

/** Dimensions of the opened world by what tiles call them. */
let current = new Map();

/** Gets a world ready to be shown, and tells what there is to see. */
export async function openWorld(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || !fs.existsSync(path.join(folder, 'level.dat'))) {
    throw new Error('There is no Minecraft world in this folder. Choose the folder of a world, which has a file called “level.dat”.');
  }
  const world = describe(folder);
  if (world.dataVersion < FIRST_VERSION) {
    throw new Error(`This world was last played in Minecraft ${world.version ?? 'before 1.9'}. Worlds are only shown from 1.18 on. Opening a copy of it in a newer Minecraft would convert it.`);
  }
  closeWorld();
  const dimensions = [];
  for (const [id, files] of dimensionsOf(folder)) {
    const found = await survey(id, files, world.x, world.z);
    if (found) dimensions.push(found);
  }
  if (dimensions.length === 0) throw new Error('This world has no finished chunks yet');
  current = new Map(dimensions.map(dimension => [`${dimension.id} ${dimension.version}`, dimension]));
  return { ...world, dimensions: dimensions.map(({ folder: _, ...dimension }) => dimension) };
}

export function closeWorld() {
  current = new Map();
  workers?.forEach(worker => worker.postMessage({ kind: 'forget' }));
}

/** Any color for a block, always the same. Only seen if the viewer has not loaded its textures. */
function colorOf(id) {
  const [r, g, b] = createHash('sha1').update(id).digest();
  return (80 + r / 3) << 16 | (80 + g / 3) << 8 | (80 + b / 3);
}

/** A tile in the format of bridge/. */
export async function worldTile(name, level, tx, tz) {
  const dimension = current.get(name);
  if (!dimension) throw new Error('The world is no longer open. Open it again.');
  const step = 2 ** level;
  const [x0, z0] = [tx * 64 * step - step, tz * 64 * step - step];
  // Each region always belongs to the same thread, which remembers its chunks.
  const shares = Array.from({ length: THREADS }, () => []);
  for (let at = 0; at < SIZE * SIZE; at += 1) {
    const rx = Math.floor((x0 + (at % SIZE) * step) / 256);
    const rz = Math.floor((z0 + Math.floor(at / SIZE) * step) / 256);
    shares[(((rx + rz * 3) % THREADS) + THREADS) % THREADS].push(at);
  }
  const { folder, biomes, fluid, hasCeiling } = dimension;
  const parts = await Promise.all(shares.map((at, i) => at.length > 0
    && ask(i, 'columns', { key: name, folder, biomes, hasGround: fluid !== 'none' && !hasCeiling, step, x0, z0, size: SIZE, at })));
  const names = new Map();
  const starts = new Array(SIZE * SIZE);
  let total = 0;
  for (const part of parts) {
    if (!part) continue;
    for (const [number, id] of part.names) names.set(number, id);
    let start = 0;
    part.at.forEach((at, i) => {
      starts[at] = part.data.subarray(start, start + part.lengths[i]);
      start += part.lengths[i];
    });
    total += start;
  }
  const text = Buffer.from(JSON.stringify([...names].map(([number, id]) => [number, id, colorOf(id)])));
  const start = 4 + Math.ceil(text.length / 4) * 4;
  const buffer = Buffer.alloc(start + total * 2);
  buffer.writeInt32LE(text.length, 0);
  text.copy(buffer, 4);
  const data = new Int16Array(total);
  let n = 0;
  for (const column of starts) {
    data.set(column, n);
    n += column.length;
  }
  Buffer.from(data.buffer).copy(buffer, start);
  return buffer;
}
