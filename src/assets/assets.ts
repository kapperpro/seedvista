/** Reads images and JSON from resource packs, falling back to Minecraft's own assets. */
import type { Datapack } from '../worldgen/datapack.ts';
import type { Json } from '../worldgen/types.ts';
import type { VersionId } from '../worldgen/versions.ts';

// jsDelivr refuses many files of this repository for its size, so it only comes second.
const MIRRORS = (version: VersionId) => [
  `https://raw.githubusercontent.com/misode/mcmeta/${version}-assets`,
  `https://cdn.jsdelivr.net/gh/misode/mcmeta@${version}-assets`,
];
/** These files never change, so downloaded ones are kept between visits. */
const CACHE_NAME = 'minecraft-assets';

const vanillaCache = new Map<string, Promise<Blob | null>>();

/** Resolves to null if the file does not exist. */
async function download(version: VersionId, path: string): Promise<Blob | null> {
  const mirrors = MIRRORS(version);
  // Not available on insecure pages.
  const cache = 'caches' in globalThis ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const stored = await cache?.match(`${mirrors[0]}/${path}`);
  if (stored) return stored.blob();
  for (const [index, base] of mirrors.entries()) {
    try {
      const response = await fetch(`${base}/${path}`);
      if (response.ok) {
        await cache?.put(`${mirrors[0]}/${path}`, response.clone()).catch(() => {});
        return await response.blob();
      }
      if (response.status === 404) return null;
    } catch (error) {
      if (index === mirrors.length - 1) throw error;
    }
  }
  throw new Error(`Could not download ${path}`);
}

function fetchVanilla(version: VersionId, path: string): Promise<Blob | null> {
  if (!path.startsWith('assets/minecraft/')) return Promise.resolve(null);
  const key = `${version}/${path}`;
  let blob = vanillaCache.get(key);
  if (!blob) {
    blob = download(version, path).catch(() => {
      vanillaCache.delete(key); // offline: try again next time
      return null;
    });
    vanillaCache.set(key, blob);
  }
  return blob;
}

/** Splits "namespace:path", with Minecraft as the default namespace. */
export function splitId(id: string): [namespace: string, path: string] {
  const colon = id.indexOf(':');
  return colon < 0 ? ['minecraft', id] : [id.slice(0, colon), id.slice(colon + 1)];
}

export class Assets {
  private readonly packs: Datapack[];

  private readonly version: VersionId;

  constructor(packs: Datapack[], version: VersionId) {
    this.version = version;
    this.packs = [...packs].reverse(); // later packs win
  }

  /** Whether a pack provides this file. */
  isCustom(path: string): boolean {
    return this.packs.some(pack => pack.assets.has(path));
  }

  async blob(path: string): Promise<Blob | null> {
    const file = this.packs.find(pack => pack.assets.has(path))?.assets.get(path);
    return file ? file.async('blob') : fetchVanilla(this.version, path);
  }

  async json(path: string): Promise<Json> {
    try {
      const blob = await this.blob(path);
      return blob ? JSON.parse(await blob.text()) : undefined;
    } catch {
      return undefined;
    }
  }

  async image(path: string): Promise<ImageData | null> {
    try {
      const blob = await this.blob(path);
      if (!blob) return null;
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      return context.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      return null;
    }
  }

  /** Names of things by translation key, from all packs. */
  async translations(): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const pack of [...this.packs].reverse()) {
      for (const path of pack.assets.keys()) {
        if (path.endsWith('/lang/en_us.json')) Object.assign(result, await this.json(path));
      }
    }
    return result;
  }
}
