import type { TextureLayer } from '../assets/blocks.ts';
import type { StructureData } from '../worldgen/structureData.ts';
import type { DimensionConfig, QuadData, Rgb } from '../worldgen/types.ts';

/** Quads of buildings are measured in these parts of a block. */
export const PARTS = 16;

/** A building seen from above, a pixel per block. */
export interface Plan {
  /** World position of the first pixel. */
  x: number;
  z: number;
  width: number;
  depth: number;
  /** RGBA. What is below water is translucent. What is below the ground is too, or missing if the world is not cut near it. */
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

/** What a structure looks like. */
export interface Building {
  /** World position its quads count from. */
  x: number;
  y: number;
  z: number;
  /** In sixteenths of a block. Null on the map, and if there is nothing of it to see. */
  quads: QuadData | null;
  /** The middle of all blocks from its position, and how far they reach from there, in blocks. */
  middle: [number, number, number];
  reach: number;
  /** Null in 3D, and if the map shows nothing of it. */
  plan: Plan | null;
  /** Y above its highest block near its icon, or null if that is below the ground. */
  top: number | null;
}

/** Colors of plants and water in a biome, by its id. */
export type BiomeColors = Record<string, { grass: Rgb; foliage: Rgb; water: Rgb }>;

export interface BuildingJob {
  id: string;
  chunkX: number;
  chunkZ: number;
  /** World position of its icon. */
  x: number;
  z: number;
  /** Highest Y to show, or null for everything. */
  layer: number | null;
  /** Whether it is for the map, or else for 3D. */
  isMap: boolean;
}

export type BuildingRequest =
  | { type: 'init'; epoch: number; config: DimensionConfig; data: StructureData; seed: string; colors: BiomeColors }
  | { type: 'build'; epoch: number; key: string; job: BuildingJob }
  | { type: 'file'; path: string; bytes: Uint8Array | null };

export type BuildingResponse =
  | { type: 'read'; epoch: number; path: string }
  /** `layers` are the textures that are new since the last one. Structures that have no looks have no building. */
  | { type: 'built'; epoch: number; key: string; building: Building | null; layers: TextureLayer[] }
  | { type: 'error'; epoch: number; key: string | null; message: string };
