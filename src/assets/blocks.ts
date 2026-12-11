/** Finds out how blocks look, and turns their textures into a texture array. */
import { asObject, type BlockLook, type Json, type Rgb, type Tint } from '../worldgen/types.ts';
import { splitId, type Assets } from './assets.ts';

/** RGBA pixels of a square texture. Alpha tells how far the biome color tints a pixel. */
export interface TextureLayer {
  size: number;
  data: Uint8ClampedArray;
}

export interface BlockSet {
  looks: BlockLook[];
  layers: TextureLayer[];
  /** Blocks without a texture. */
  missing: string[];
}

interface Faces {
  top: string;
  side: string;
  bottom: string;
}

const NAMED_FACES: Record<string, [top: string, side: string, bottom: string]> = {
  podzol: ['podzol_top', 'podzol_side', 'dirt'],
  mycelium: ['mycelium_top', 'mycelium_side', 'dirt'],
  crimson_nylium: ['crimson_nylium', 'crimson_nylium_side', 'netherrack'],
  warped_nylium: ['warped_nylium', 'warped_nylium_side', 'netherrack'],
  sandstone: ['sandstone_top', 'sandstone', 'sandstone_bottom'],
  red_sandstone: ['red_sandstone_top', 'red_sandstone', 'red_sandstone_bottom'],
  basalt: ['basalt_top', 'basalt_side', 'basalt_top'],
  bone_block: ['bone_block_top', 'bone_block_side', 'bone_block_top'],
  deepslate: ['deepslate_top', 'deepslate', 'deepslate_top'],
  snow_block: ['snow', 'snow', 'snow'],
  magma_block: ['magma', 'magma', 'magma'],
  water: ['water_still', 'water_still', 'water_still'],
  lava: ['lava_still', 'lava_still', 'lava_still'],
};

const TINTS: Record<string, Tint> = {
  water: 'water',
  oak_leaves: 'foliage',
  jungle_leaves: 'foliage',
  acacia_leaves: 'foliage',
  dark_oak_leaves: 'foliage',
  mangrove_leaves: 'foliage',
};

/** Leaves whose tint is the same in every biome. */
const FIXED_TINTS: Record<string, Rgb> = {
  birch_leaves: [128, 167, 85],
  spruce_leaves: [97, 153, 97],
};

const texturePath = (id: string) => {
  const [namespace, path] = splitId(id);
  return `assets/${namespace}/textures/${path}.png`;
};

function vanillaFaces(name: string): Faces {
  const named = NAMED_FACES[name]
    ?? (/_(log|stem)$/.test(name) ? [`${name}_top`, name, `${name}_top`] : [name, name, name]);
  const [top, side, bottom] = named.map(texture => `minecraft:block/${texture}`);
  return { top, side, bottom };
}

/** The first model mentioned in a blockstate file. */
function firstModel(json: Json): string | undefined {
  if (Array.isArray(json)) return json.map(firstModel).find(Boolean);
  const object = asObject(json);
  if (typeof object.model === 'string') return object.model;
  return Object.values(object).map(firstModel).find(Boolean);
}

/** Follows a block's model to its textures. */
async function modelFaces(assets: Assets, id: string): Promise<Faces | null> {
  const [namespace, name] = splitId(id);
  let model = firstModel(await assets.json(`assets/${namespace}/blockstates/${name}.json`));
  const textures: Record<string, string> = {};
  for (let depth = 0; model && depth < 8; depth += 1) {
    const [modelNamespace, modelPath] = splitId(model);
    const json = asObject(await assets.json(`assets/${modelNamespace}/models/${modelPath}.json`));
    for (const [key, value] of Object.entries(asObject(json.textures))) {
      // Newer versions may wrap the name of a texture.
      const texture = typeof value === 'string' ? value : asObject(value).sprite;
      if (typeof texture === 'string') textures[key] ??= texture;
    }
    model = typeof json.parent === 'string' ? json.parent : undefined;
  }
  const resolve = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      let value: string | undefined = textures[key];
      for (let i = 0; value?.startsWith('#') && i < 8; i += 1) value = textures[value.slice(1)];
      if (value && !value.startsWith('#')) return value;
    }
    return undefined;
  };
  const top = resolve('top', 'up', 'end', 'all', 'texture', 'cross', 'particle', ...Object.keys(textures));
  if (!top) return null;
  return {
    top,
    side: resolve('side', 'north', 'wall', 'all', 'texture', 'particle') ?? top,
    bottom: resolve('bottom', 'down', 'end', 'all', 'texture') ?? top,
  };
}

/** Crops animations to their first frame and fills holes, as leaves have. */
function toLayer(image: ImageData): TextureLayer {
  const size = Math.min(image.width, image.height);
  const data = new Uint8ClampedArray(size * size * 4);
  const sum = [0, 0, 0];
  let opaque = 0;
  for (let y = 0; y < size; y += 1) {
    data.set(image.data.subarray(y * image.width * 4, (y * image.width + size) * 4), y * size * 4);
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    opaque += 1;
    for (let c = 0; c < 3; c += 1) sum[c] += data[i + c];
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) for (let c = 0; c < 3; c += 1) data[i + c] = (sum[c] / Math.max(1, opaque)) * 0.55;
    data[i + 3] = 0;
  }
  return { size, data };
}

/** Tints a whole layer: by the biome with a color of null, or for good with a given one. */
function tintLayer({ size, data }: TextureLayer, color: Rgb | null): TextureLayer {
  const tinted = data.slice();
  for (let i = 0; i < tinted.length; i += 4) {
    if (color) for (let c = 0; c < 3; c += 1) tinted[i + c] = (tinted[i + c] * color[c]) / 255;
    else tinted[i + 3] = 255;
  }
  return { size, data: tinted };
}

/** The side of a grass block: dirt with a tinted overlay. */
function grassSide(side: ImageData, overlay: ImageData): TextureLayer {
  const layer = toLayer(side);
  if (overlay.width !== side.width) return layer;
  for (let i = 0; i < layer.data.length; i += 4) {
    if (overlay.data[i + 3] < 128) continue;
    layer.data.set(overlay.data.subarray(i, i + 3), i);
    layer.data[i + 3] = 255;
  }
  return layer;
}

function averageColor({ data }: TextureLayer): Rgb {
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c += 1) sum[c] += data[i + c];
  return sum.map(value => value / (data.length / 4)) as unknown as Rgb;
}

const isGray = ([r, g, b]: Rgb) => Math.max(r, g, b) - Math.min(r, g, b) < 12;

/** A stable color for blocks without a texture. */
function fallbackLayer(id: string): TextureLayer {
  let h = 0;
  for (const char of id) h = (h * 31 + char.codePointAt(0)!) | 0;
  return { size: 1, data: new Uint8ClampedArray([90 + (h & 127), 90 + ((h >> 7) & 127), 90 + ((h >> 14) & 127), 0]) };
}

export async function loadBlocks(ids: string[], assets: Assets): Promise<BlockSet> {
  const layers: TextureLayer[] = [{ size: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }];
  const layerIndex = new Map<string, number>();
  const missing: string[] = [];

  const addLayer = (key: string, layer: TextureLayer): number => {
    let index = layerIndex.get(key);
    if (index === undefined) {
      index = layers.push(layer) - 1;
      layerIndex.set(key, index);
    }
    return index;
  };

  const load = async (id: string): Promise<BlockLook> => {
    const [namespace, name] = splitId(id);
    if (id === 'minecraft:grass_block') {
      const [top, side, overlay, bottom] = await Promise.all(
        ['grass_block_top', 'grass_block_side', 'grass_block_side_overlay', 'dirt']
          .map(texture => assets.image(texturePath(`block/${texture}`))),
      );
      if (top && side && overlay && bottom) {
        const topLayer = tintLayer(toLayer(top), null);
        return {
          id,
          top: addLayer('grass top', topLayer),
          side: addLayer('grass side', grassSide(side, overlay)),
          bottom: addLayer('minecraft:block/dirt', toLayer(bottom)),
          tint: 'grass',
          color: averageColor(topLayer),
        };
      }
    }

    let faces = namespace === 'minecraft' ? vanillaFaces(name) : await modelFaces(assets, id);
    faces ??= vanillaFaces(name).top ? { top: `${namespace}:block/${name}`, side: `${namespace}:block/${name}`, bottom: `${namespace}:block/${name}` } : null;
    let topImage = await assets.image(texturePath(faces!.top));
    if (!topImage && namespace === 'minecraft') {
      const found = await modelFaces(assets, id);
      if (found) {
        faces = found;
        topImage = await assets.image(texturePath(found.top));
      }
    }
    if (!topImage) {
      missing.push(id);
      const layer = fallbackLayer(id);
      const index = addLayer(`missing ${id}`, layer);
      return { id, top: index, side: index, bottom: index, tint: 'none', color: averageColor(layer) };
    }

    const fixedTint = namespace === 'minecraft' ? FIXED_TINTS[name] : undefined;
    let tint: Tint = (namespace === 'minecraft' && TINTS[name]) || 'none';
    // Gray leaves and grass from packs are meant to be tinted.
    if (namespace !== 'minecraft' && /leaves|grass/.test(name) && isGray(averageColor(toLayer(topImage)))) {
      tint = name.includes('leaves') ? 'foliage' : 'grass';
    }
    const layerOf = async (texture: string, image?: ImageData | null): Promise<number> => {
      const key = `${texture}${tint === 'none' ? '' : ' tinted'}${fixedTint ? ' fixed' : ''}`;
      const known = layerIndex.get(key);
      if (known !== undefined) return known;
      const source = image ?? (await assets.image(texturePath(texture)));
      let layer = toLayer(source ?? topImage);
      if (fixedTint) layer = tintLayer(layer, fixedTint);
      else if (tint !== 'none') layer = tintLayer(layer, null);
      return addLayer(key, layer);
    };
    const top = await layerOf(faces!.top, topImage);
    return {
      id,
      top,
      side: await layerOf(faces!.side),
      bottom: await layerOf(faces!.bottom),
      tint,
      color: averageColor(layers[top]),
    };
  };

  const loaded = await Promise.all(ids.map(load));
  // Images arrive in any order, but the same world should always get the same numbers.
  const order = [0];
  const renumber = (index: number): number => {
    const known = order.indexOf(index);
    return known >= 0 ? known : order.push(index) - 1;
  };
  const looks = loaded.map(look => ({ ...look, top: renumber(look.top), side: renumber(look.side), bottom: renumber(look.bottom) }));
  return { looks, layers: order.map(index => layers[index]), missing };
}

/** Scales all layers to the same size, for a texture array. Pixels are averaged, never smeared across blocks. */
export function packLayers(layers: TextureLayer[], size: number): Uint8Array<ArrayBuffer> {
  const packed = new Uint8Array(layers.length * size * size * 4);
  let to = 0;
  for (const { size: from, data } of layers) {
    for (let y = 0; y < size; y += 1) {
      const y0 = Math.floor((y * from) / size);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * from) / size));
      for (let x = 0; x < size; x += 1) {
        const x0 = Math.floor((x * from) / size);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * from) / size));
        const count = (x1 - x0) * (y1 - y0);
        for (let c = 0; c < 4; c += 1) {
          let sum = 0;
          for (let sy = y0; sy < y1; sy += 1) {
            for (let sx = x0; sx < x1; sx += 1) sum += data[(sy * from + sx) * 4 + c];
          }
          packed[to++] = Math.round(sum / count);
        }
      }
    }
  }
  return packed;
}
