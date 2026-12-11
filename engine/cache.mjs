/** Keeps finished tiles in a folder, for as long as the program runs and at most an hour after they were last used. */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { DATA } from './data.mjs';

const ROOT = path.join(DATA, 'cache');
/** Every running program has a folder of its own. */
const FOLDER = path.join(ROOT, String(process.pid));
const UNUSED = 60 * 60_000;
const MAX_BYTES = 3 * 2 ** 30;

const deflate = promisify(zlib.deflate);
/** For each world, its files with their sizes, and when it was last used. */
const worlds = new Map();
let bytes = 0;

const remove = folder => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Ids of other running programs; folders of those that have ended are removed. */
function others() {
  if (!fs.existsSync(ROOT)) return [];
  return fs.readdirSync(ROOT).filter(name => {
    if (name === String(process.pid)) return false;
    if (isRunning(Number(name))) return true;
    remove(path.join(ROOT, name));
    return false;
  });
}

function drop(key) {
  for (const size of worlds.get(key).files.values()) bytes -= size;
  worlds.delete(key);
  try {
    remove(path.join(FOLDER, key));
  } catch {
    // A file is in use; it goes when the program ends.
  }
}

export function clear() {
  for (const key of [...worlds.keys()]) drop(key);
}

export const size = () => bytes;

/** `onIdle` is called now and then, `onEnd` at the end if no other program is running. */
export function begin(onIdle, onEnd) {
  remove(FOLDER);
  others();
  fs.mkdirSync(FOLDER, { recursive: true });
  setInterval(() => {
    for (const [key, { used }] of worlds) if (Date.now() - used > UNUSED) drop(key);
    onIdle(UNUSED);
  }, 60_000).unref();
  process.on('exit', () => {
    try {
      remove(FOLDER);
      if (others().length === 0) onEnd();
    } catch {
      // The next start removes the rest.
    }
  });
}

function open(key) {
  let world = worlds.get(key);
  if (!world) worlds.set(key, world = { files: new Map(), used: 0 });
  world.used = Date.now();
  return world;
}

/** Names of the tiles there are of a world. */
export const list = key => [...open(key).files.keys()];

/** A tile, deflated, or null. */
export async function read(key, name) {
  if (!open(key).files.has(name)) return null;
  return fs.promises.readFile(path.join(FOLDER, key, name)).catch(() => null);
}

export async function write(key, name, data) {
  const packed = await deflate(data, { level: 1 });
  for (const other of [...worlds.keys()].sort((a, b) => worlds.get(a).used - worlds.get(b).used)) {
    if (bytes + packed.length <= MAX_BYTES) break;
    if (other !== key) drop(other);
  }
  if (bytes + packed.length > MAX_BYTES) return;
  const folder = path.join(FOLDER, key);
  await fs.promises.mkdir(folder, { recursive: true });
  // Two writers must not mix.
  const part = path.join(folder, `${name}.${Math.random().toString(36).slice(2)}`);
  await fs.promises.writeFile(part, packed);
  await fs.promises.rename(part, path.join(folder, name));
  const { files } = open(key);
  bytes += packed.length - (files.get(name) ?? 0);
  files.set(name, packed.length);
}
