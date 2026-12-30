/** Opens worlds saved on this computer, which only the program can read, see engine/worlds.mjs. */
import { useCallback, useMemo, useState } from 'react';
import type { DimensionConfig } from './worldgen/types.ts';
import { versionOfData, type VersionId } from './worldgen/versions.ts';

/** A world as it is listed. */
export interface WorldEntry {
  path: string;
  name: string;
  /** The Minecraft version it was last played in. */
  version: string | null;
  lastPlayed: number;
  /** The launcher or the profile it belongs to. */
  place: string;
  isTooOld: boolean;
}

type SavedDimension = Pick<DimensionConfig, 'id' | 'minY' | 'height' | 'seaLevel' | 'hasCeiling' | 'fluid'> & {
  biomes: string[];
  blocks: string[];
  /** Changes with what is saved. */
  version: string;
  /** The middle of what there is. */
  middle: [number, number];
};

interface OpenedWorld {
  path: string;
  name: string;
  version: string | null;
  dataVersion: number;
  seed: string | null;
  /** Where the player was last. */
  x: number;
  z: number;
  dimensions: SavedDimension[];
}

export interface SavedWorld extends Omit<OpenedWorld, 'dimensions'> {
  dimensions: DimensionConfig[];
  /** Whose textures suit it. */
  looksLike: VersionId;
}

export interface SavedWorldState {
  world: SavedWorld | null;
  isOpening: boolean;
  error: string | null;
  find: () => Promise<{ worlds: WorldEntry[]; canBrowse: boolean }>;
  browse: () => Promise<string | null>;
  open: (path: string) => Promise<SavedWorld | null>;
  close: () => void;
}

async function call(path: string, body?: object): Promise<unknown> {
  const response = await fetch(`/engine/${path}`, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'X-Seed-Viewer': '1' },
  });
  if (!response.headers.get('Content-Type')?.includes('json')) throw new Error('Worlds can only be opened in the SeedVista program.');
  const result = (await response.json()) as { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

const toConfig = ({ biomes, blocks, version, middle: _, ...dimension }: SavedDimension): DimensionConfig => ({
  ...dimension,
  noise: {}, densityFunctions: {}, settings: {}, surfaceRule: undefined, biomeSource: undefined, carvers: {},
  defaultBlock: dimension.fluid === 'lava' ? 'minecraft:netherrack' : dimension.fluid === 'none' ? 'minecraft:end_stone' : 'minecraft:stone',
  warnings: [],
  engine: { url: '/engine/world', token: '', mods: version, biomes, blocks, isSaved: true },
});

export function useSavedWorld(): SavedWorldState {
  const [world, setWorld] = useState<SavedWorld | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(async (path: string) => {
    setIsOpening(true);
    setError(null);
    try {
      const { dimensions, ...rest } = (await call('world/open', { path })) as OpenedWorld;
      const opened = { ...rest, dimensions: dimensions.map(toConfig), looksLike: versionOfData(rest.dataVersion) };
      setWorld(opened);
      return opened;
    } catch (reason) {
      // What was open before is closed by now, or stays as it is.
      setError((reason as Error).message);
      return null;
    } finally {
      setIsOpening(false);
    }
  }, []);
  const close = useCallback(() => {
    setWorld(null);
    setError(null);
    call('world/close', {}).catch(() => {});
  }, []);
  const find = useCallback(async () => (await call('worlds')) as { worlds: WorldEntry[]; canBrowse: boolean }, []);
  const browse = useCallback(async () => ((await call('world/browse', {})) as { path: string | null }).path, []);
  return useMemo(() => ({ world, isOpening, error, find, browse, open, close }), [world, isOpening, error, find, browse, open, close]);
}
