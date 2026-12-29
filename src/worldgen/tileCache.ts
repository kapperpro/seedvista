/** Finished tiles, kept by the program in a folder (see engine/cache.mjs) or on the website by the browser. */
import { IS_WEBSITE } from '../target.ts';
import * as browserCache from './browserCache.ts';
import type { TileJob, TileResult, World } from './types.ts';

const HEADERS = { 'X-Seed-Viewer': '1' };
/** Changes whenever tiles come out differently. */
const FORMAT = 4;

/** Names a world by everything its tiles depend on. Null if that is not known. */
async function keyOf(world: World, seed: bigint): Promise<string | null> {
  const { engine, ...config } = world.config;
  if (engine && !engine.mods) return null;
  const parts = [FORMAT, seed.toString(), { ...config, engine: engine && { mods: engine.mods, biomes: engine.biomes, blocks: engine.blocks } }, world.biomes, world.blocks, world.style];
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Where tiles of a world are kept, and the names of those there are. Null without a cache. */
export async function openCache(world: World, seed: bigint): Promise<{ key: string; names: Set<string> } | null> {
  const key = await keyOf(world, seed);
  if (!key) return null;
  if (IS_WEBSITE) return { key, names: new Set(await browserCache.openWorld(key)) };
  const response = await fetch(`/engine/cache/${key}`, { headers: HEADERS });
  if (!response.ok || !response.headers.get('Content-Type')?.includes('json')) return null;
  return { key, names: new Set((await response.json()) as string[]) };
}

export function cacheName({ kind, level, tx, tz, layer, caves }: TileJob): string {
  return [kind, level, tx, tz, layer ?? 'all', caves === undefined ? 'any' : caves ? 'caves' : 'none'].join('_');
}

type Plain = Record<string, unknown>;
interface Packed {
  type: string;
  at: number;
  length: number;
}

const ARRAYS = { Int16Array, Uint16Array, Uint8Array, Uint8ClampedArray } as const;
const align = (size: number) => Math.ceil(size / 4) * 4;

/** All numbers of a tile in one piece: the length of a description, that itself, and the arrays. */
function pack(tile: object): Blob {
  const parts: ArrayBufferView<ArrayBuffer>[] = [];
  let at = 0;
  const describe = (value: unknown): unknown => {
    if (ArrayBuffer.isView(value)) {
      const array = value as Uint8Array<ArrayBuffer>;
      const item = { type: array.constructor.name, at, length: array.length } satisfies Packed;
      parts.push(array, new Uint8Array(align(array.byteLength) - array.byteLength));
      at += align(array.byteLength);
      return item;
    }
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, describe(item)]));
  };
  const text = new TextEncoder().encode(JSON.stringify(describe(tile)));
  const header = new Uint8Array(align(text.length) + 4).fill(32);
  new DataView(header.buffer).setUint32(0, header.length - 4, true);
  header.set(text, 4);
  return new Blob([header, ...parts]);
}

function unpack(buffer: ArrayBuffer): object {
  const start = 4 + new DataView(buffer).getUint32(0, true);
  const restore = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    const { type, at, length } = value as Packed;
    // Copies, so that each can be handed over and freed alone.
    if (type in ARRAYS) return new ARRAYS[type as keyof typeof ARRAYS](buffer, start + at, length).slice();
    return Object.fromEntries(Object.entries(value as Plain).map(([name, item]) => [name, restore(item)]));
  };
  return restore(JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, start - 4)))) as object;
}

export async function loadTile(key: string, job: TileJob): Promise<TileResult['tile'] | null> {
  try {
    if (IS_WEBSITE) {
      const data = await browserCache.read(key, cacheName(job));
      return data && (unpack(data) as TileResult['tile']);
    }
    const response = await fetch(`/engine/cache/${key}/${cacheName(job)}`, { headers: HEADERS });
    return response.status === 200 ? (unpack(await response.arrayBuffer()) as TileResult['tile']) : null;
  } catch {
    return null;
  }
}

let storing = 0;

/** Must be called before the tile's arrays are handed over. */
export function storeTile(key: string, job: TileJob, tile: TileResult['tile']) {
  // Rather than falling behind, some are left out.
  if (storing >= 24) return;
  storing += 1;
  const body = pack(tile);
  const stored: Promise<unknown> = IS_WEBSITE
    ? browserCache.write(key, cacheName(job), body)
    : fetch(`/engine/cache/${key}/${cacheName(job)}`, { method: 'POST', body, headers: HEADERS, priority: 'low' });
  stored
    .catch(() => {})
    .finally(() => { storing -= 1; });
}
