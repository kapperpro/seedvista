import { cacheName, openCache } from './tileCache.ts';
import { IS_PHONE } from '../target.ts';
import { tileKey, type TileJob, type TileResult, type WorkerRequest, type WorkerResponse, type World } from './types.ts';

export interface PoolEvents {
  onTile(result: TileResult): void;
  /** Tiles still to come. */
  onPending(count: number): void;
  onError(message: string): void;
}

interface Slot {
  worker: Worker;
  jobs: number;
}

/** Several jobs per worker keep it busy while the graphics card prepares the next ones. */
const JOBS_PER_WORKER = 3;

/** A tile and the same with caves can be on their way at once. */
const jobKey = (job: TileJob) => `${tileKey(job)}${job.caves ? ' caves' : ''}`;

/** Spreads tile generation over a pool of workers. */
export class TilePool {
  private readonly slots: Slot[];
  private readonly events: PoolEvents;
  private readonly gpu?: Worker;
  private readonly running = new Set<string>();
  private queue: TileJob[] = [];
  private epoch = 0;
  /** Undefined until it is known whether there is one. */
  private cache: Awaited<ReturnType<typeof openCache>> | undefined;
  private world?: World;
  private seed?: bigint;

  constructor(events: PoolEvents) {
    this.events = events;
    // One core stays free for the page itself, and on phones only half of them are fast.
    const cores = navigator.hardwareConcurrency || 4;
    const count = IS_PHONE ? Math.min(4, Math.max(1, cores >> 1)) : Math.min(16, Math.max(1, cores - 1));
    this.slots = Array.from({ length: count }, () => {
      const worker = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, jobs: 0 };
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.receive(slot, event.data);
      worker.onerror = event => this.fail(event.message || 'The terrain worker could not start');
      return slot;
    });
    if (navigator.gpu && !IS_PHONE) {
      this.gpu = new Worker(new URL('./gpu/gpu.worker.ts', import.meta.url), { type: 'module' });
      for (const { worker } of this.slots) {
        const { port1, port2 } = new MessageChannel();
        worker.postMessage({ type: 'connect' } satisfies WorkerRequest, [port1]);
        this.gpu.postMessage({ type: 'connect' } satisfies WorkerRequest, [port2]);
      }
    }
  }

  /** Sets the world to generate. Tiles of the previous one that are still running are dropped. */
  configure(world: World, seed: bigint) {
    if (world === this.world && seed === this.seed) return;
    this.world = world;
    this.seed = seed;
    this.epoch += 1;
    this.queue = [];
    this.running.clear();
    this.cache = undefined;
    const { epoch } = this;
    const open = (cache: Awaited<ReturnType<typeof openCache>>) => {
      if (epoch !== this.epoch || this.cache !== undefined) return;
      this.cache = cache;
      this.dispatch();
    };
    openCache(world, seed).then(open, () => open(null));
    setTimeout(open, 1500, null);
    this.gpu?.postMessage({ type: 'init', epoch: this.epoch, world, seed: seed.toString() } satisfies WorkerRequest);
    for (const slot of this.slots) {
      slot.jobs = 0;
      this.post(slot, { type: 'init', epoch: this.epoch, world, seed: seed.toString() });
    }
  }

  /** Replaces all waiting jobs, most important first. */
  request(jobs: TileJob[]) {
    if (!this.world) return;
    this.queue = jobs.filter(job => !this.running.has(jobKey(job))).reverse(); // taken from the end
    this.dispatch();
  }

  dispose() {
    this.epoch += 1;
    this.slots.forEach(({ worker }) => worker.terminate());
    this.gpu?.terminate();
  }

  private post(slot: Slot, message: WorkerRequest) {
    slot.worker.postMessage(message);
  }

  private dispatch() {
    const { cache } = this;
    if (cache === undefined) return;
    for (let round = 0; round < JOBS_PER_WORKER; round += 1) {
      for (const slot of this.slots) {
        if (slot.jobs > round) continue;
        const job = this.queue.pop();
        if (!job) break;
        slot.jobs += 1;
        this.running.add(jobKey(job));
        this.post(slot, { type: 'tile', epoch: this.epoch, job, cache: cache?.key ?? null, isCached: cache?.names.has(cacheName(job)) ?? false });
      }
    }
    this.events.onPending(this.queue.length + this.running.size);
  }

  private receive(slot: Slot, message: WorkerResponse) {
    if (message.epoch !== this.epoch) return;
    if (message.type === 'error') {
      this.fail(message.message);
      return;
    }
    slot.jobs -= 1;
    this.running.delete(jobKey(message.result.job));
    this.cache?.names.add(cacheName(message.result.job));
    this.dispatch();
    this.events.onTile(message.result);
  }

  private fail(message: string) {
    this.queue = [];
    this.running.clear();
    // Ignore whatever is still in flight; the next configure() starts the generators again.
    this.epoch += 1;
    this.world = undefined;
    this.events.onPending(0);
    this.events.onError(message);
  }
}
