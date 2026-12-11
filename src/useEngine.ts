/** Has mods run by a Minecraft server in the background, see the engine folder. */
import { useEffect, useState } from 'react';
import type { PackFile } from './worldgen/datapack.ts';
import type { DimensionConfig } from './worldgen/types.ts';
import { nearestVersion, type VersionId } from './worldgen/versions.ts';

interface Status {
  phase: 'idle' | 'installing' | 'starting' | 'ready' | 'failed';
  message: string;
  hasConsent: boolean;
  version?: string;
  loader?: string;
  /** World types the mods add, and the one in use. */
  worldTypes?: string[];
  worldType?: string;
  /** Libraries found on this computer that the mods needed. */
  added?: string[];
  url?: string;
  token?: string;
}

interface Info {
  dimensions: (Pick<DimensionConfig, 'id' | 'minY' | 'height' | 'seaLevel' | 'hasCeiling' | 'fluid'> & { biomes: string[] })[];
  blocks: string[];
  /** Dimensions that failed. */
  broken: string[];
}

export interface EngineRequest {
  packs: PackFile[];
  seed: string;
  /** Null for whichever suits the mods. */
  version: string | null;
  worldType: string | null;
}

export interface EngineState {
  /** What it is doing, until it is done. */
  progress: string | null;
  error: string | null;
  needsConsent: boolean;
  consent: () => void;
  version: VersionId | null;
  loader: string | null;
  worldTypes: string[];
  worldType: string | null;
  added: string[];
  broken: string[];
  /** Null until terrain can be generated. */
  dimensions: DimensionConfig[] | null;
}

let ids = new WeakMap<File, Promise<string>>();

async function call(path: string, body?: BodyInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/engine/${path}`, { method: body === undefined ? 'GET' : 'POST', body, headers: { 'X-Seed-Viewer': '1' } });
  } catch {
    throw new Error('The program that runs mods has stopped. Start it again and reload this page.');
  }
  const isJson = response.headers.get('Content-Type')?.includes('json') ?? false;
  if (!isJson) throw new Error('Mods can only be run if this page was started with the Terrain Seed Viewer program.');
  const result = (await response.json()) as { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

function upload(file: File): Promise<string> {
  let id = ids.get(file);
  if (!id) {
    id = call('file', file).then(result => (result as { id: string }).id);
    id.catch(() => ids.delete(file));
    ids.set(file, id);
  }
  return id;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function toConfigs({ dimensions, blocks }: Info, url: string, token: string, mods: string): DimensionConfig[] {
  return dimensions.map(({ biomes, ...dimension }) => ({
    ...dimension,
    noise: {}, densityFunctions: {}, settings: {}, surfaceRule: undefined, biomeSource: undefined, carvers: {},
    defaultBlock: dimension.fluid === 'lava' ? 'minecraft:netherrack' : dimension.fluid === 'none' ? 'minecraft:end_stone' : 'minecraft:stone',
    warnings: [],
    engine: { url, token, mods, biomes, blocks },
  }));
}

/** Runs the mods of a request for as long as there is one. */
export function useEngine(request: EngineRequest | null): EngineState {
  const [result, setResult] = useState<{ request: EngineRequest; status?: Status; error?: string; progress?: string; dimensions?: DimensionConfig[]; broken?: string[] } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!request) return undefined;
    let isCancelled = false;
    const update = (patch: Omit<Partial<NonNullable<typeof result>>, 'request'>) => {
      if (!isCancelled) setResult(old => ({ ...(old?.request === request ? old : {}), request, ...patch }));
    };
    const run = async () => {
      update({ progress: 'Preparing mods…', error: undefined });
      let status = (await call('status')) as Status;
      update({ status });
      if (!status.hasConsent) return;
      const uploadAll = () => Promise.all(request.packs.map(async ({ file }) => ({ id: await upload(file), name: file.name })));
      let files = await uploadAll();
      if (isCancelled) return;
      const { seed, version, worldType } = request;
      const start = () => call('start', JSON.stringify({ seed, version, worldType, files }));
      await start().catch(async () => {
        // Uploaded files do not stay forever.
        ids = new WeakMap();
        files = await uploadAll();
        await start();
      });
      while (!isCancelled) {
        status = (await call('status')) as Status;
        update({ status, progress: status.message });
        if (status.phase === 'failed') throw new Error(status.message);
        if (status.phase === 'idle') throw new Error('The mods were stopped, perhaps by another window of this program.');
        if (status.phase === 'ready') break;
        await wait(400);
      }
      if (isCancelled) return;
      update({ progress: 'Exploring the world…' });
      const url = status.url!;
      const token = status.token!;
      const response = await fetch(`${url}/info?token=${token}`);
      if (!response.ok) throw new Error(`The mods could not generate terrain: ${await response.text()}`);
      const info = (await response.json()) as Info;
      update({ progress: undefined, dimensions: toConfigs(info, url, token, JSON.stringify([files, status.version, status.worldType])), broken: info.broken });
    };
    run().catch((error: Error) => update({ error: error.message, progress: undefined }));
    return () => {
      isCancelled = true;
    };
  }, [request, attempt]);

  // The server takes a lot of memory.
  const isOn = request !== null;
  useEffect(() => {
    if (!isOn) return undefined;
    return () => {
      call('release', '').catch(() => {});
    };
  }, [isOn]);

  const current = request !== null && result?.request === request ? result : null;
  const status = current?.status;
  return {
    progress: request === null ? null : current ? current.progress ?? null : 'Preparing mods…',
    error: current?.error ?? null,
    needsConsent: status?.hasConsent === false,
    consent: () => {
      call('consent', '').then(() => setAttempt(n => n + 1), (error: Error) => setResult(old => old && { ...old, error: error.message }));
    },
    version: status?.version ? nearestVersion(status.version) : null,
    loader: status?.loader ? `${status.loader} ${status.version}` : null,
    worldTypes: status?.worldTypes ?? [],
    worldType: status?.worldType ?? null,
    added: status?.added ?? [],
    broken: current?.broken ?? [],
    dimensions: current?.dimensions ?? null,
  };
}
