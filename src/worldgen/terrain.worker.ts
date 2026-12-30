import { fetchColumns } from './engine.ts';
import type { GpuData, GpuMessage, GpuReply, GpuRequest } from './gpu/types.ts';
import { loadTile, storeTile } from './tileCache.ts';
import { TileBuilder } from './tiles.ts';
import type { TileResult, WorkerRequest, WorkerResponse } from './types.ts';

let currentEpoch = -1;
let builder: TileBuilder | undefined;

/** All arrays in a tile, which can be handed over instead of being copied. */
const buffersOf = (value: object): ArrayBuffer[] => Object.values(value).flatMap(item =>
  ArrayBuffer.isView(item) ? [item.buffer as ArrayBuffer] : typeof item === 'object' && item !== null ? buffersOf(item as object) : []);

const send = (message: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

let gpuPort: MessagePort | undefined;
let gpuCount = 0;
const gpuWaiting = new Map<number, (reply: Omit<GpuReply, 'id'>) => void>();

/** Asks the graphics card; gives null if that has to wait or cannot do it. */
function askGpu(epoch: number, request: GpuRequest): Promise<Omit<GpuReply, 'id'>> {
  if (!gpuPort) return Promise.resolve({ values: null, isUnavailable: true });
  const id = (gpuCount += 1);
  gpuPort.postMessage({ id, epoch, request } satisfies GpuMessage);
  return new Promise(resolve => gpuWaiting.set(id, resolve));
}

self.onmessage = async ({ data, ports }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.type === 'connect') {
      [gpuPort] = ports;
      gpuPort.onmessage = ({ data: { id, ...reply } }: MessageEvent<GpuReply>) => {
        gpuWaiting.get(id)?.(reply);
        gpuWaiting.delete(id);
      };
      return;
    }
    if (data.type === 'init') {
      currentEpoch = data.epoch;
      builder = undefined;
      builder = new TileBuilder(data.world, BigInt(data.seed));
      return;
    }
    const { epoch, job, cache } = data;
    if (epoch !== currentEpoch || !builder) return;
    if (cache && data.isCached) {
      const tile = await loadTile(cache, job);
      if (epoch !== currentEpoch || !builder) return;
      if (tile) {
        send({ type: 'tile', epoch, result: { job, kind: job.kind, tile } as TileResult }, buffersOf(tile));
        return;
      }
    }
    const { engine } = builder;
    const columns = engine && await fetchColumns(engine, builder.dimension, builder.roof, job, job.layer !== null || (job.kind === 'mesh' && job.caves !== false));
    const gpu: GpuData = {};
    const ask = async (request: GpuRequest): Promise<void> => {
      const { values, isUnavailable } = await askGpu(epoch, request);
      if (isUnavailable && request.instead) return ask(request.instead);
      gpu[request.kind] = values;
      if (isUnavailable) gpu.isUnavailable = true;
    };
    await Promise.all(builder.gpuRequests(job, job.kind).map(ask));
    if (epoch !== currentEpoch || !builder) return;
    if (job.kind === 'mesh') {
      const tile = builder.mesh(job, columns, gpu);
      if (cache) storeTile(cache, job, tile);
      send(
        { type: 'tile', epoch, result: { job, kind: 'mesh', tile } },
        buffersOf(tile),
      );
    } else {
      const tile = builder.map(job, columns, gpu);
      if (cache) storeTile(cache, job, tile);
      send({ type: 'tile', epoch, result: { job, kind: 'map', tile } }, [tile.pixels.buffer, tile.heights.buffer, tile.biomes.buffer]);
    }
  } catch (error) {
    if (data.type === 'connect' || data.epoch !== currentEpoch) return;
    builder = undefined;
    send({ type: 'error', epoch: data.epoch, message: error instanceof Error ? error.message : String(error) });
  }
};
