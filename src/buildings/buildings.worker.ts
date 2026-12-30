import type { Json, JsonObject } from '../worldgen/types.ts';
import { withoutNamespace } from '../worldgen/types.ts';
import { createGenerator } from '../worldgen/generator.ts';
import { StructureFinder } from '../worldgen/structures.ts';
import { VOID } from '../worldgen/SurfaceFinder.ts';
import { assemble, isAssembled, prepare, type Ground } from './assemble.ts';
import { drawBuilding, type Paints } from './build.ts';
import { Grid } from './Grid.ts';
import { Library } from './Library.ts';
import { hasModel, makeModel } from './models.ts';
import { placePiece, supportPiece } from './place.ts';
import { Shapes } from './shapes.ts';
import type { BiomeColors, Building, BuildingJob, BuildingRequest, BuildingResponse } from './types.ts';

/** How many textures the graphics card takes at once; all of them take 256. */
const MAX_LAYERS = (() => {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  const layers: number = gl?.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) ?? 256;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return Math.min(2048, layers);
})();

interface World {
  epoch: number;
  structures: Record<string, JsonObject>;
  colors: BiomeColors;
  finder: StructureFinder;
  ground: Ground;
  /** Heights of the ground that can be seen, which in the nether is below its roof. */
  visibleHeightAt: Ground['heightAt'];
  library: Library;
  shapes: Shapes;
  /** Textures the page has by now. */
  sent: number;
}

const PLAIN: Paints = { grass: [145, 189, 89], foliage: [119, 171, 47], water: [63, 118, 228] };
/** Pieces of ground kept in memory. */
const MAX_GROUNDS = 2000;

let world: World | null = null;
const waiting = new Map<string, ((bytes: Uint8Array | null) => void)[]>();
/** One building after the other. */
let last: Promise<void> = Promise.resolve();

const send = (message: BuildingResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

/** Files are read by the page, which knows the packs. */
function read(epoch: number, path: string): Promise<Uint8Array | null> {
  return new Promise(resolve => {
    const others = waiting.get(path);
    if (others) others.push(resolve);
    else {
      waiting.set(path, [resolve]);
      send({ type: 'read', epoch, path });
    }
  });
}

async function readImage(epoch: number, path: string): Promise<ImageData | null> {
  const bytes = await read(epoch, path);
  if (!bytes) return null;
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
}

async function readJson(epoch: number, path: string): Promise<Json> {
  const bytes = await read(epoch, path);
  try {
    return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
  } catch {
    return undefined;
  }
}

/** Heights of the ground, a chunk at a time. */
function groundOf(heightsIn: (chunkX: number, chunkZ: number) => Int16Array, { minY, seaLevel, fluid }: Ground['config']): Ground['heightAt'] {
  const known = new Map<string, Int16Array>();
  return (x, z, withFluid) => {
    const key = `${x >> 4} ${z >> 4}`;
    let heights = known.get(key);
    if (!heights) {
      if (known.size >= MAX_GROUNDS) known.clear();
      known.set(key, (heights = heightsIn(x >> 4, z >> 4)));
    }
    const top = heights[(z & 15) * 16 + (x & 15)];
    const ground = top === VOID ? minY : top;
    return withFluid && fluid !== 'none' ? Math.max(ground, seaLevel) : ground;
  };
}

async function build({ structures, colors, finder, ground, visibleHeightAt, library, shapes }: World, { id, chunkX, chunkZ, x, z, layer }: BuildingJob): Promise<Building | null> {
  const json = structures[id];
  const type = withoutNamespace(json?.type);
  if (!isAssembled(type) && !hasModel(type)) return null;
  await prepare(library, type, json);
  const start = finder.begin({ id, chunkX, chunkZ });
  if (!start) return null;
  const { config, seed } = ground;
  const grid = new Grid();
  if (isAssembled(type)) {
    // Single heights are faster to find one by one.
    const { pieces } = assemble(library, { config, seed, heightAt: (px, pz, withFluid) => finder.heightAt(px, pz, withFluid) }, start, chunkX, chunkZ);
    for (const piece of pieces) placePiece(piece, library, grid, ground);
    if (typeof json.terrain_adaptation === 'string' && json.terrain_adaptation.startsWith('beard') && json.project_start_to_heightmap !== undefined) {
      const soil = id.includes('desert') ? 'sandstone' : 'dirt';
      for (const piece of pieces) supportPiece(piece, library, grid, ground, soil);
    }
  } else makeModel(start, ground, chunkX, chunkZ).build(grid);
  const paints = colors[finder.biomeAt(x, ground.heightAt(x, z, true), z)] ?? PLAIN;
  return drawBuilding(grid, shapes, paints, { hasCeiling: config.hasCeiling, heightAt: visibleHeightAt, seaLevel: config.fluid === 'water' ? config.seaLevel : -Infinity, layer, x, z });
}

self.onmessage = ({ data }: MessageEvent<BuildingRequest>) => {
  if (data.type === 'file') {
    const callbacks = waiting.get(data.path);
    waiting.delete(data.path);
    callbacks?.forEach(callback => callback(data.bytes));
    return;
  }
  const { epoch } = data;
  if (data.type === 'init') {
    world = null;
    try {
      const { config, colors } = data;
      const seed = BigInt(data.seed);
      const generator = createGenerator(config, seed);
      const finder = new StructureFinder(config, generator, data.data, seed);
      const heightAt = groundOf((x, z) => finder.heightsIn(x, z), config);
      world = {
        epoch, colors, finder, sent: 0,
        structures: data.data.structures,
        ground: { config, seed, heightAt },
        visibleHeightAt: config.hasCeiling ? groundOf((x, z) => generator.surface.sample(x * 16, z * 16, 1, 16), config) : heightAt,
        library: new Library(path => read(epoch, path)),
        shapes: new Shapes({ json: path => readJson(epoch, path), image: path => readImage(epoch, path) }, MAX_LAYERS),
      };
    } catch (error) {
      send({ type: 'error', epoch, key: null, message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  const { key, job } = data;
  last = last.then(async () => {
    const current = world;
    if (!current || current.epoch !== epoch) return;
    try {
      const building = await build(current, job);
      const layers = current.shapes.layers.slice(current.sent);
      current.sent += layers.length;
      send({ type: 'built', epoch, key, building, layers }, building
        ? [building.quads.places.buffer, building.quads.sizes.buffer, building.quads.colors.buffer, ...(building.plan ? [building.plan.pixels.buffer] : [])]
        : []);
    } catch (error) {
      send({ type: 'error', epoch, key, message: error instanceof Error ? error.message : String(error) });
    }
  });
};
