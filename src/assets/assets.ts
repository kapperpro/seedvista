/** Reads images and JSON from resource packs, falling back to Minecraft's own assets. */
import { minecraftJar } from '../mojang/minecraft.ts';
import type { Datapack } from '../worldgen/datapack.ts';
import type { Json } from '../worldgen/types.ts';
import type { VersionId } from '../worldgen/versions.ts';

const vanillaCache = new Map<string, Promise<Blob | null>>();

/** Resolves to null if the file does not exist. */
function fetchVanilla(version: VersionId, path: string): Promise<Blob | null> {
  if (!path.startsWith('assets/minecraft/')) return Promise.resolve(null);
  const key = `${version}/${path}`;
  let blob = vanillaCache.get(key);
  if (!blob) {
    blob = minecraftJar(version).read(path).then(bytes => bytes && new Blob([bytes])).catch(() => {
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
