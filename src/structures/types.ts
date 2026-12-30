import type { FoundStructure, StructureSource } from '../worldgen/structures.ts';
import type { StructureData } from '../worldgen/structureData.ts';
import type { DimensionConfig } from '../worldgen/types.ts';

/** Structures that belong together in the filter, such as all villages. */
export interface StructureGroup {
  key: string;
  name: string;
  kinds: string[];
}

/** A structure to show on the map. */
export interface Marker {
  id: string;
  name: string;
  group: string;
  /** The chunk it starts in. */
  chunkX: number;
  chunkZ: number;
  x: number;
  /** Rough height, only good enough for the underworld. */
  y: number;
  z: number;
}

/** What is known about the structures of a world. */
export interface StructureInfo {
  groups: StructureGroup[];
  warnings: string[];
  /** Groups that are too close together to be shown from this far away. */
  tooFar: string[];
  isLoading: boolean;
  /** Set if structures could not be computed at all. */
  error: string | null;
}

/** Chunks to search, ends included. */
export interface StructureJob {
  set: string;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export type StructureRequest =
  | { type: 'init'; epoch: number; config: DimensionConfig; data: StructureData; seed: string }
  | { type: 'find'; epoch: number; key: string; job: StructureJob };

export type StructureResponse =
  | { type: 'ready'; epoch: number; sources: StructureSource[]; warnings: string[] }
  | { type: 'found'; epoch: number; key: string; found: FoundStructure[] }
  | { type: 'error'; epoch: number; message: string };
