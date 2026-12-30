export type Json = unknown;
export type JsonObject = Record<string, Json>;

/** Registries read from vanilla and from datapacks. */
export const CATEGORIES = [
  'noise',
  'noise_settings',
  'density_function',
  'dimension',
  'dimension_type',
  'biome',
  'placed_feature',
  'configured_feature',
  'configured_carver',
  'material_rule',
  'material_condition',
  'multi_noise_biome_source_parameter_list',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Resource id ("minecraft:overworld") -> parsed JSON, per registry. */
export type Registries = Record<Category, Record<string, Json>>;

export function emptyRegistries(): Registries {
  return Object.fromEntries(CATEGORIES.map(category => [category, {}])) as Registries;
}

export function asObject(value: Json): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}

export function withNamespace(id: string): string {
  return id.includes(':') ? id : `minecraft:${id}`;
}

export function withoutNamespace(value: Json): string {
  return typeof value === 'string' ? value.replace(/^minecraft:/, '') : '';
}

/** Block id of a block state. */
export function blockName(state: Json): string {
  const name = asObject(state).Name;
  return typeof name === 'string' ? withNamespace(name) : 'minecraft:air';
}

/** The generator settings of one dimension, seed excluded. */
export interface DimensionConfig {
  id: string;
  noise: Record<string, Json>;
  densityFunctions: Record<string, Json>;
  /** Noise settings reduced to the fields that affect terrain shape and climate. */
  settings: JsonObject;
  surfaceRule: Json;
  biomeSource: Json;
  /** Definitions of cave carvers. */
  carvers: Record<string, Json>;
  defaultBlock: string;
  minY: number;
  height: number;
  seaLevel: number;
  fluid: 'water' | 'lava' | 'none';
  hasCeiling: boolean;
  /** How the terrain differs from Minecraft's. */
  warnings: string[];
  /** Set if a Minecraft server generates the terrain, see the engine folder. */
  engine?: EngineWorld;
}

export interface EngineWorld {
  /** Tells which mods are running. */
  mods: string;
  url: string;
  token: string;
  /** Ids of biomes, in the order the engine numbers them. */
  biomes: string[];
  /** Ids of blocks that the terrain is made of. */
  blocks: string[];
  /** Whether this is a world as it was saved, to which nothing must be added. */
  isSaved?: boolean;
}

/** sRGB, 0–255. */
export type Rgb = readonly [number, number, number];

export type Tint = 'none' | 'grass' | 'foliage' | 'water';

/** How a block looks: texture layers of its faces and which biome color tints them. */
export interface BlockLook {
  id: string;
  top: number;
  side: number;
  bottom: number;
  tint: Tint;
  /** Average color of the top, before tinting. */
  color: Rgb;
  /** Without a texture: the color to fill the block with, linear. */
  flat?: Rgb;
}

export type TreeShape = 'round' | 'conifer' | 'giantConifer' | 'umbrella' | 'dark' | 'cherry';

export interface TreeKind {
  log: string;
  leaves: string;
  shape: TreeShape;
  /** Leaf radius in blocks. */
  radius: number;
  minHeight: number;
  maxHeight: number;
  trunkWidth: 1 | 2;
  /** Share among the trees of its biome. */
  weight: number;
}

export interface Forest {
  kinds: TreeKind[];
  /** Roughly how many trees grow in a chunk. */
  perChunk: number;
}

export interface Biome {
  id: string;
  name: string;
  grass: Rgb;
  foliage: Rgb;
  water: Rgb;
  temperature: number;
  precipitation: boolean;
  forest: Forest;
  /** Ids or definitions of cave carvers. */
  carvers: Json[];
}

/** Everything workers need to generate one dimension. */
export interface World {
  config: DimensionConfig;
  biomes: Biome[];
  blocks: BlockLook[];
  /** Real block textures, or colors by elevation. */
  style: 'blocks' | 'elevation';
}

/** Terrain is made in square tiles of this many columns a side. */
export const TILE_SAMPLES = 64;

/** A tile of level `n` samples every 2^n blocks, so it covers 64 · 2^n blocks a side. */
export interface TileId {
  level: number;
  tx: number;
  tz: number;
  /** Highest Y to show, cutting the world open; null shows the surface. */
  layer: number | null;
}

export type TileKind = 'mesh' | 'map';

export interface TileJob extends TileId {
  kind: TileKind;
  /** False to leave out caves, which take mods much longer. */
  caves?: boolean;
}

export function tileKey({ kind, level, tx, tz, layer }: TileJob): string {
  return `${kind}:${level}:${tx},${tz}:${layer ?? ''}`;
}

interface TileColumns {
  /** Surface Y per column, row-major (z, x). VOID marks columns without terrain. */
  heights: Int16Array<ArrayBuffer>;
  /** Index into the world's biomes, per column. */
  biomes: Uint16Array<ArrayBuffer>;
}

/** Rectangles that are parallel to the axes. */
export interface QuadData {
  /** Per quad: X, Y and Z of its lowest corner from the tile's, and its width. */
  places: Int16Array<ArrayBuffer>;
  /** Per quad: its height, and its texture layer. */
  sizes: Uint16Array<ArrayBuffer>;
  /** Per quad: linear RGB, and which way it faces, see QuadBuffer. */
  colors: Uint8Array<ArrayBuffer>;
  /** Lowest and highest Y. */
  low: number;
  high: number;
}

export interface MeshTile extends TileColumns {
  /** Blocks that one step of X or Z stands for in quads. */
  unit: number;
  /** Nearby, where columns are solid: for each column where its part of `runs` starts, then one more. See SurfaceFinder. */
  starts?: Uint16Array<ArrayBuffer>;
  runs?: Int16Array<ArrayBuffer>;
  solid: QuadData;
  /** Cave walls that can only be seen from below ground. */
  caves: QuadData;
  fluid: QuadData;
}

export interface MapTile extends TileColumns {
  /** RGBA. */
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

export type TileResult = { job: TileJob } & (
  | { kind: 'mesh'; tile: MeshTile }
  | { kind: 'map'; tile: MapTile }
);

export type WorkerRequest =
  /** Comes with a port to the worker for the graphics card. */
  | { type: 'connect' }
  | { type: 'init'; epoch: number; world: World; seed: string }
  /** With the key of the world in the tile cache, and whether the tile is there. */
  | { type: 'tile'; epoch: number; job: TileJob; cache: string | null; isCached: boolean };

export type WorkerResponse =
  | { type: 'error'; epoch: number; message: string }
  | { type: 'tile'; epoch: number; result: TileResult };
