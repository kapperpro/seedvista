/** Part of the terrain that the graphics card computes for a tile. */
export interface GpuRequest {
  /**
   * `columns`: the surface and climate of each column. `corners`: all inner values at cell corners, see SurfaceFinder.
   * `blocks`: which blocks are solid, as bits in the order of BlockBits.
   */
  kind: 'columns' | 'corners' | 'blocks';
  x0: number;
  z0: number;
  step: number;
  /** Columns per side. */
  size: number;
  /** What to ask for if this can never be done for this world. */
  instead?: GpuRequest;
}

/** What the graphics card computed for a tile. */
export type GpuData = Partial<Record<GpuRequest['kind'], Float32Array | null>> & {
  /** Whether the graphics card cannot help at all, rather than just not this time. */
  isUnavailable?: boolean;
};

/** What `columns` gives per column: the surface, then the climate there in the order of `climateFunctions`. */
export const COLUMN_VALUES = 7;

/** From a terrain worker. */
export interface GpuMessage {
  id: number;
  epoch: number;
  request: GpuRequest;
}

/** To a terrain worker; null if it has to do without. */
export interface GpuReply {
  id: number;
  values: Float32Array<ArrayBuffer> | null;
  /** Whether it will never do such requests for this world. */
  isUnavailable: boolean;
}
