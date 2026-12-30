import { listBiomes } from '../worldgen/biomes.ts';
import { carversOf } from '../worldgen/carvers.ts';
import type { Datapack } from '../worldgen/datapack.ts';
import { forestOf } from '../worldgen/forests.ts';
import { DELTA_BIOME, DELTA_BLOCKS, END_BLOCKS } from '../worldgen/landmarks.ts';
import { listSurfaceBlocks } from '../worldgen/surfaceRules.ts';
import { asObject, type Biome, type BlockLook, type DimensionConfig, type Registries, type Rgb } from '../worldgen/types.ts';
import type { VersionId } from '../worldgen/versions.ts';
import { Assets, splitId } from './assets.ts';
import { loadBlocks, type TextureLayer } from './blocks.ts';

/** A dimension with the looks of its biomes and blocks. */
export interface Scenery {
  config: DimensionConfig;
  biomes: Biome[];
  blocks: BlockLook[];
  layers: TextureLayer[];
  warnings: string[];
}

const unpack = (value: number): Rgb => [(value >> 16) & 255, (value >> 8) & 255, value & 255];
const average = (a: Rgb, b: Rgb): Rgb => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

const DEFAULT_GRASS: Rgb = [145, 189, 89];
const DEFAULT_FOLIAGE: Rgb = [119, 171, 47];
const DEFAULT_WATER = 0x3f76e4;

function titleCase(path: string): string {
  return path.replace(/^.*\//, '').replaceAll('_', ' ').replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase());
}

function describeBiome(
  id: string, registries: Registries, colormaps: { grass: ImageData | null; foliage: ImageData | null },
  translations: Record<string, string>,
): Biome {
  const json = asObject(registries.biome[id]);
  const effects = asObject(json.effects);
  const temperature = Number(json.temperature ?? 0.5);
  const downfall = Number(json.downfall ?? 0.5);
  const fromMap = (map: ImageData | null, fallback: Rgb): Rgb => {
    if (!map) return fallback;
    const t = Math.min(1, Math.max(0, temperature));
    const d = Math.min(1, Math.max(0, downfall)) * t;
    const at = (Math.floor((1 - d) * 255) * map.width + Math.floor((1 - t) * 255)) * 4;
    return [map.data[at], map.data[at + 1], map.data[at + 2]];
  };
  const color = (key: string, fallback: Rgb): Rgb => {
    const value = effects[key];
    if (typeof value === 'number') return unpack(value);
    // Newer versions write colors as "#rrggbb".
    if (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)) return unpack(Number.parseInt(value.slice(1), 16));
    return fallback;
  };

  let grass = color('grass_color', fromMap(colormaps.grass, DEFAULT_GRASS));
  if (effects.grass_color_modifier === 'dark_forest') grass = average(grass, unpack(0x28340a));
  if (effects.grass_color_modifier === 'swamp') grass = unpack(0x6a7039);
  const [namespace, path] = splitId(id);
  return {
    id,
    name: translations[`biome.${namespace}.${path.replaceAll('/', '.')}`] ?? titleCase(path),
    grass,
    foliage: color('foliage_color', fromMap(colormaps.foliage, DEFAULT_FOLIAGE)),
    water: color('water_color', unpack(DEFAULT_WATER)),
    temperature,
    // Up to 1.19.2 this was "rain", "snow" or "none".
    precipitation: json.has_precipitation !== false && json.precipitation !== 'none',
    forest: forestOf(json, registries),
    carvers: carversOf(json.carvers),
  };
}

export async function loadScenery(
  config: DimensionConfig, registries: Registries, packs: Datapack[], version: VersionId,
): Promise<Scenery> {
  const assets = new Assets(packs, version);
  const [grass, foliage, translations] = await Promise.all([
    assets.image('assets/minecraft/textures/colormap/grass.png'),
    assets.image('assets/minecraft/textures/colormap/foliage.png'),
    assets.translations(),
  ]);
  const ids = config.engine?.biomes ?? listBiomes(config.biomeSource);
  const biomes = ids.map(id => describeBiome(id, registries, { grass, foliage }, translations));
  // Saved worlds have their own trees.
  if (config.engine?.isSaved) biomes.forEach(biome => { biome.forest = { ...biome.forest, kinds: [] }; });
  const blockIds = new Set([
    config.defaultBlock,
    ...(config.engine?.blocks ?? listSurfaceBlocks(config.surfaceRule)),
    ...biomes.flatMap(biome => biome.forest.kinds.flatMap(kind => [kind.log, kind.leaves])),
    ...(config.id === 'minecraft:the_end' ? END_BLOCKS : []),
    ...(ids.includes(DELTA_BIOME) ? DELTA_BLOCKS : []),
    ...['water', 'lava', 'ice', 'snow_block'].map(name => `minecraft:${name}`),
  ]);
  const { looks, layers, missing } = await loadBlocks([...blockIds], assets);

  const warnings: string[] = [];
  const unknown = ids.filter(id => registries.biome[id] === undefined && !(config.engine?.isSaved && id.startsWith('minecraft:')));
  if (unknown.length > 0) warnings.push(`Biomes without data, shown with default colors: ${unknown.join(', ')}`);
  if (missing.length > 0) {
    warnings.push(`No texture found for ${missing.join(', ')}. Add the matching resource pack or mod .jar to see it.`);
  }
  return { config, biomes, blocks: looks, layers, warnings };
}
