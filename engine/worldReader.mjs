/** Reads chunks of saved worlds, in threads of their own (see worlds.mjs). Files are only ever opened for reading. */
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync, inflateSync } from 'node:zlib';
import { matterOf, AIR, FLUID, SOLID } from './matter.mjs';
import { Nbt } from './nbt.mjs';

const { index: thread, count: threads } = workerData;
const NONE = -32768;
/** Finished chunks to remember: as they are, and as samples for distant terrain. */
const MAX_CHUNKS = 400;
const MAX_SAMPLES = 16000;

// ---- blocks ---------------------------------------------------------------------------------------------------------

/** Numbers of blocks by id. Threads number on their own, so the numbers of each differ from those of all others. */
const numbers = new Map();
const names = [];

function numberOf(id) {
  let number = numbers.get(id);
  if (number === undefined) {
    // Numbers have to fit into 15 bits.
    number = Math.min(Math.floor(32767 / threads) - 1, names.length) * threads + thread;
    numbers.set(id, number);
    names[(number - thread) / threads] = id;
  }
  return number;
}

const kinds = new Map();

/** What a block is made of, and its number. */
function kindOf(id, properties) {
  const isWet = properties?.waterlogged === 'true';
  const key = isWet ? `${id} wet` : id;
  let kind = kinds.get(key);
  if (!kind) {
    let matter = matterOf(id);
    let name = id;
    if (matter === FLUID) name = id === 'minecraft:lava' ? id : 'minecraft:water';
    else if (matter === AIR && isWet) [matter, name] = [FLUID, 'minecraft:water'];
    kind = { matter, id: matter === AIR ? 0 : numberOf(name), name, isSnow: id === 'minecraft:snow' };
    kinds.set(key, kind);
  }
  return kind;
}

/** Entries are names, or objects that say more; lists that mix both wrap the names. */
function entryOf(entry) {
  if (typeof entry === 'string') return kindOf(entry);
  return kindOf(entry.Name ?? entry.id ?? entry[''] ?? 'minecraft:air', entry.Properties ?? entry.properties);
}

// ---- chunks ---------------------------------------------------------------------------------------------------------

const WANTED = new Set(['Status', 'status', 'sections', 'Y', 'block_states', 'biomes', 'palette', 'data', 'Name', 'id', 'Properties', 'properties', 'waterlogged', '']);
const headers = new Map();

/** The places of chunks in a region file, read again only if it changed. */
function headerOf(file) {
  let known = headers.get(file);
  const now = Date.now();
  if (known && now - known.checked < 5000) return known;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  if (!known || known.time !== stat.mtimeMs) {
    const table = Buffer.alloc(4096);
    if (stat.size >= 8192) {
      const handle = fs.openSync(file, 'r');
      try {
        fs.readSync(handle, table, 0, 4096, 0);
      } finally {
        fs.closeSync(handle);
      }
    }
    known = { time: stat.mtimeMs, table };
    headers.set(file, known);
  }
  known.checked = now;
  return known;
}

/** The data of a chunk, or null if it does not exist or cannot be read. */
function load(folder, cx, cz, open) {
  const name = `r.${cx >> 5}.${cz >> 5}.mca`;
  const file = path.join(folder, name);
  const header = headerOf(file);
  if (!header) return null;
  const place = header.table.readUInt32BE(((cz & 31) << 5 | cx & 31) * 4);
  if (place === 0) return null;
  let handle = open.get(file);
  if (handle === undefined) open.set(file, handle = fs.openSync(file, 'r'));
  const raw = Buffer.allocUnsafe((place & 255) * 4096);
  const read = fs.readSync(handle, raw, 0, raw.length, (place >>> 8) * 4096);
  if (read < 5) return null;
  const length = raw.readUInt32BE(0);
  const how = raw[4];
  // Very large chunks have files of their own.
  const data = how & 128 ? fs.readFileSync(path.join(folder, `c.${cx}.${cz}.mcc`)) : raw.subarray(5, 4 + length);
  switch (how & 127) {
    case 1: return gunzipSync(data);
    case 2: return inflateSync(data);
    case 3: return data;
    default: return null;
  }
}

/** The number of bits for each entry of a palette. */
const bitsFor = (length, least) => Math.max(least, 32 - Math.clz32(length - 1));

/** Sections of a chunk by height, or null if it is not finished. */
function parse(data) {
  const root = new Nbt(data, WANTED).read();
  if (String(root.Status ?? root.status).replace('minecraft:', '') !== 'full' || !root.sections) return null;
  const sections = [];
  for (const { Y, block_states: blocks, biomes } of root.sections) {
    if (!blocks?.palette) continue;
    const palette = blocks.palette.map(entryOf);
    sections.push({
      y: Y,
      palette: palette.length > 1 && !blocks.data ? palette.slice(0, 1) : palette,
      data: palette.length > 1 ? blocks.data : null,
      bits: bitsFor(palette.length, 4),
      isEmpty: palette.every(kind => kind.matter === AIR),
      biomes: biomes?.palette ?? ['minecraft:plains'],
      biomeData: (biomes?.palette.length ?? 0) > 1 ? biomes.data : null,
      biomeBits: bitsFor(biomes?.palette.length ?? 1, 1),
    });
  }
  return sections.sort((a, b) => a.y - b.y);
}

/** Reads entry `at` of numbers packed into longs, none of which crosses from one long to the next. */
function unpack(data, bits, at) {
  const perLong = Math.floor(64 / bits);
  const long = Math.floor(at / perLong) * 8;
  const shift = (at % perLong) * bits;
  // The low half comes last.
  const low = data.readUInt32BE(long + 4);
  const high = data.readUInt32BE(long);
  const mask = (1 << bits) - 1;
  if (shift >= 32) return (high >>> (shift - 32)) & mask;
  if (shift + bits <= 32) return (low >>> shift) & mask;
  return ((low >>> shift) | (high << (32 - shift))) & mask;
}

function biomeAt(sections, x, y, z) {
  const section = sections.find(one => one.y === y >> 4) ?? sections[y < sections[0].y * 16 ? 0 : sections.length - 1];
  if (!section.biomeData) return section.biomes[0];
  return section.biomes[unpack(section.biomeData, section.biomeBits, ((y & 15) >> 2) << 4 | (z >> 2) << 2 | x >> 2)];
}

// ---- columns --------------------------------------------------------------------------------------------------------

/** Kinds of blocks of a column from the bottom, reused for all. */
let column = [];
const out = new Int16Array(65536);
/** The block standing in for a thin layer of snow, which has no height of its own here. */
const SNOW = () => numberOf('minecraft:snow_block');

/**
 * Writes a column as the bridge does (see bridge/Dimension.java) and returns the length: biome, Y of the fluid on top or
 * NONE, that fluid, how many solid runs; and for each run from the top its top, its bottom, and its strata.
 * Fluid below something solid counts as solid, or it would be missing.
 */
function encode(sections, x, z, biomeIds, isDistant) {
  if (!sections || sections.length === 0) {
    out[0] = 0;
    out[1] = NONE;
    out[2] = out[3] = 0;
    return 4;
  }
  const minY = sections[0].y * 16;
  const height = (sections.at(-1).y + 1) * 16 - minY;
  if (column.length < height) column = new Array(height);
  column.fill(null, 0, height);
  let top = -1;
  let highest = -1;
  for (let s = sections.length - 1; s >= 0; s -= 1) {
    const { y, palette, data, bits, isEmpty } = sections[s];
    if (isEmpty) continue;
    const base = y * 16 - minY;
    for (let dy = 15; dy >= 0; dy -= 1) {
      const kind = data ? palette[unpack(data, bits, dy << 8 | z << 4 | x)] : palette[0];
      if (!kind || (kind.matter === AIR && !kind.isSnow)) continue;
      column[base + dy] = kind;
      if (highest < 0 && kind.matter !== AIR) highest = base + dy;
      if (top < 0 && kind.matter === SOLID) top = base + dy;
    }
  }
  out[0] = Math.max(0, biomeIds.get(biomeAt(sections, x, minY + Math.max(0, highest), z)) ?? 0);
  out[1] = NONE;
  out[2] = 0;
  if (highest > top) {
    out[1] = minY + highest + 1;
    out[2] = column[highest].id;
  }
  const isFilled = i => column[i] !== null && column[i].matter !== AIR;
  let n = 4;
  let runs = 0;
  for (let i = top; i >= 0; runs += 1) {
    let bottom = i;
    while (bottom > 0 && isFilled(bottom - 1)) bottom -= 1;
    // From afar, nothing below the first thick piece of ground matters.
    const isLast = isDistant && bottom > 0 && (i - bottom >= 8 || runs === 2);
    out[n] = minY + i + 1;
    out[n + 1] = isLast ? minY : minY + bottom;
    const limit = isDistant ? 12 : runs < 3 ? 32 : 6;
    let found = 0;
    let last = -1;
    for (let y = i; y >= bottom && found < limit; y -= 1) {
      const id = y === i && column[y + 1]?.isSnow ? SNOW() : column[y].id;
      if (id === last) continue;
      last = id;
      out[n + 3 + found * 2] = id;
      out[n + 4 + found * 2] = i - y;
      found += 1;
    }
    out[n + 2] = found;
    n += 3 + found * 2;
    if (isLast) {
      runs += 1;
      break;
    }
    i = bottom - 1;
    while (i >= 0 && !isFilled(i)) i -= 1;
  }
  out[3] = runs;
  return n;
}

/** Remembers a limited number of things, and forgets the oldest first. */
class Memory extends Map {
  constructor(limit) {
    super();
    this.limit = limit;
  }

  keep(key, value) {
    if (this.size >= this.limit) this.delete(this.keys().next().value);
    this.set(key, value);
    return value;
  }
}

const chunks = new Memory(MAX_CHUNKS);
const samples = new Memory(MAX_SAMPLES);

function chunkAt(world, cx, cz, open) {
  const key = `${world.key} ${cx} ${cz}`;
  const known = chunks.get(key);
  if (known !== undefined) return known;
  let sections = null;
  try {
    const data = load(world.folder, cx, cz, open);
    sections = data && parse(data);
  } catch {
    // Minecraft may be writing it right now, or it is damaged. Either way, it is not there.
  }
  return chunks.keep(key, sections);
}

/** Every fourth column of a chunk, both ways: where each starts, and then all of them. */
function samplesAt(world, cx, cz, isDistant, open) {
  const key = `${world.key} ${cx} ${cz} ${isDistant}`;
  const known = samples.get(key);
  if (known) return known;
  const sections = chunkAt(world, cx, cz, open);
  const starts = [0];
  const parts = [];
  for (let i = 0; i < 16; i += 1) {
    const length = encode(sections, (i & 3) * 4, (i >> 2) * 4, world.biomes, isDistant);
    parts.push(out.slice(0, length));
    starts.push(starts[i] + length);
    if (!sections) break;
  }
  const data = new Int16Array(starts.at(-1));
  parts.forEach((part, i) => data.set(part, starts[i]));
  return samples.keep(key, { starts, data, isEmpty: !sections });
}

/** The columns of a tile that belong to this thread: `at` says which, `lengths` how long they are. */
function columnsOf({ world, step, x0, z0, size, at }) {
  const open = new Map();
  const lengths = new Uint16Array(at.length);
  let data = new Int16Array(at.length * 32);
  let n = 0;
  try {
    // Columns of the same chunk follow each other.
    const order = Array.from(at.keys());
    if (step < 16) {
      const chunkOf = i => ((z0 + Math.floor(at[i] / size) * step) >> 4) * 1e6 + ((x0 + (at[i] % size) * step) >> 4);
      order.sort((a, b) => chunkOf(a) - chunkOf(b) || a - b);
    }
    const sorted = Uint16Array.from(order, i => at[i]);
    sorted.forEach((where, i) => {
      const x = x0 + (where % size) * step;
      const z = z0 + Math.floor(where / size) * step;
      let part;
      if (step >= 4) {
        const { starts, data: all, isEmpty } = samplesAt(world, x >> 4, z >> 4, step >= 8 && world.hasGround, open);
        const sample = isEmpty ? 0 : ((z & 15) >> 2) << 2 | (x & 15) >> 2;
        part = all.subarray(starts[sample], starts[sample + 1]);
      } else {
        part = out.subarray(0, encode(chunkAt(world, x >> 4, z >> 4, open), x & 15, z & 15, world.biomes, false));
      }
      if (n + part.length > data.length) {
        const larger = new Int16Array(Math.max(data.length * 2, n + part.length));
        larger.set(data);
        data = larger;
      }
      data.set(part, n);
      lengths[i] = part.length;
      n += part.length;
    });
    return { at: sorted, lengths, data: data.slice(0, n), names: [...namesIn(data, lengths)] };
  } finally {
    for (const handle of open.values()) fs.closeSync(handle);
  }
}

/** Numbers and ids of all blocks in some columns. */
function namesIn(data, lengths) {
  const found = new Map();
  const add = number => {
    if (!found.has(number)) found.set(number, names[(number - thread) / threads]);
  };
  let start = 0;
  for (const length of lengths) {
    if (data[start + 1] !== NONE) add(data[start + 2]);
    let n = start + 4;
    for (let run = 0; run < data[start + 3]; run += 1) {
      for (let i = 0; i < data[n + 2]; i += 1) add(data[n + 3 + i * 2]);
      n += 3 + data[n + 2] * 2;
    }
    start += length;
  }
  return found;
}

/** What some chunks are made of. */
function survey({ folder, chunks: list }) {
  const open = new Map();
  const blocks = {};
  const biomes = new Set();
  const fluids = {};
  let [low, high, roofs, open_, count] = [Infinity, -Infinity, 0, 0, 0];
  try {
    for (const [cx, cz] of list) {
      let sections = null;
      try {
        const data = load(folder, cx, cz, open);
        sections = data && parse(data);
      } catch {
        continue;
      }
      if (!sections?.length) continue;
      count += 1;
      for (const section of sections) {
        for (const { matter, name } of section.palette) if (matter !== AIR) blocks[name] = (blocks[name] ?? 0) + 1;
        section.biomes.forEach(biome => biomes.add(biome));
      }
      low = Math.min(low, sections[0].y * 16);
      high = Math.max(high, (sections.at(-1).y + 1) * 16);
      const length = encode(sections, 8, 8, new Map(), false);
      if (length === 4 && out[1] === NONE) open_ += 1;
      if (out[1] !== NONE) {
        const key = `${names[(out[2] - thread) / threads]} ${out[1]}`;
        fluids[key] = (fluids[key] ?? 0) + 1;
      }
      if (length > 4 && names[(out[7] - thread) / threads] === 'minecraft:bedrock') roofs += 1;
    }
  } finally {
    for (const handle of open.values()) fs.closeSync(handle);
  }
  return { blocks, biomes: [...biomes], fluids, low, high, roofs, open: open_, count };
}

const worlds = new Map();

parentPort.on('message', ({ id, kind, job }) => {
  try {
    if (kind === 'forget') {
      worlds.clear();
      chunks.clear();
      samples.clear();
      headers.clear();
      return;
    }
    if (kind === 'survey') {
      parentPort.postMessage({ id, result: survey(job) });
      return;
    }
    let world = worlds.get(job.key);
    if (!world) worlds.set(job.key, world = { key: job.key, folder: job.folder, hasGround: job.hasGround, biomes: new Map(job.biomes.map((biome, i) => [biome, i])) });
    const result = columnsOf({ ...job, world });
    parentPort.postMessage({ id, result }, [result.data.buffer, result.lengths.buffer, result.at.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
