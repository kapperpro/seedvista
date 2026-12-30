/** The only worker that talks to the graphics card, on behalf of all others. */
import type { WorkerRequest } from '../types.ts';
import { GpuGenerator } from './GpuGenerator.ts';
import type { GpuMessage, GpuReply, GpuRequest } from './types.ts';

interface Waiting {
  port: MessagePort;
  id: number;
  request: GpuRequest;
}

/** Batches on their way at the same time. */
const MAX_RUNNING = 3;
/** Milliseconds that tiles wait for the graphics card to get ready. */
const PATIENCE = 4000;
/** Milliseconds that a batch on a fast graphics card should take at most. */
const BATCH_TIME = 48;
/** A graphics card that takes more milliseconds than this for a tile is slow: it could hardly draw the page meanwhile. */
const SLOW_TILE = 8;
/** Batches after which it is known how fast the graphics card is. They get larger as long as they take less than TRIAL_TIME. */
const TRIALS = 3;
const TRIAL_TIME = 24;
/** Milliseconds that a slow graphics card rests after a batch, at most. */
const MAX_REST = 100;
/** Tiles that wait for a slow graphics card at most; the processor is faster with whatever comes on top. */
const MAX_BACKLOG = 4;

let epoch = -1;
let generator: GpuGenerator | null = null;
let waiting: Waiting[] = [];
/** Those that came before the graphics card was ready. */
let early: Waiting[] = [];
let isStarting = false;
let running = 0;
/** Whether a batch has the graphics card to itself. */
let isAlone = false;
/** Whether a slow graphics card gets time to draw the page. */
let isResting = false;
let device: Promise<GPUDevice | null> | undefined;

interface Pace {
  /** Milliseconds that the graphics card takes for one request. */
  time: number;
  /** Requests in the next batch, until it is known how fast it is. */
  size: number;
  batches: number;
}
/** By kind and size of the request, for this world. */
const paces = new Map<string, Pace>();

const paceOf = ({ kind, size }: GpuRequest) => paces.get(`${kind} ${size}`);
const isKnown = (request: GpuRequest) => (paceOf(request)?.batches ?? 0) >= TRIALS;
const isSlow = (request: GpuRequest) => isKnown(request) && paceOf(request)!.time > SLOW_TILE;

/** Learns how fast the graphics card is from a batch that it had to itself. */
function learn(request: GpuRequest, count: number, total: number) {
  const own = total / count;
  const pace = paceOf(request) ?? { time: own, size: 1, batches: 0 };
  paces.set(`${request.kind} ${request.size}`, pace);
  pace.batches += 1;
  // Whatever else is going on can only make it slower.
  pace.time = Math.min(own, pace.time * 1.05);
  if (total < TRIAL_TIME) pace.size *= 2;
}

async function openDevice(): Promise<GPUDevice | null> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  const size = Math.min(1 << 28, maxBufferSize, maxStorageBufferBindingSize);
  const opened = await adapter.requestDevice({ requiredLimits: { maxBufferSize: size, maxStorageBufferBindingSize: size } });
  // The terrain workers go on without it.
  void opened.lost.then(() => {
    generator = null;
    device = undefined;
  });
  return opened;
}

const reply = ({ port, id, request }: Waiting, values: GpuReply['values']) =>
  port.postMessage({ id, values, isUnavailable: !values && (generator?.lacks(request) ?? true) } satisfies GpuReply, values ? [values.buffer] : []);

function pump() {
  while (running < MAX_RUNNING && waiting.length > 0 && !isResting && !isAlone) {
    const used = generator;
    const first = waiting[0].request;
    // One batch at a time until it is known how long they take, or if that is long.
    const needsAll = !isKnown(first) || isSlow(first);
    if (used && running > 0 && needsAll) return;
    if (!used) {
      waiting.splice(0).forEach(item => reply(item, null));
      return;
    }
    const pace = paceOf(first);
    const size = !isKnown(first) ? pace?.size ?? 1 : isSlow(first) ? 1 : Math.floor(BATCH_TIME / pace!.time);
    const capacity = Math.min(used.capacity(first), size);
    const batch: Waiting[] = [];
    waiting = waiting.filter(item => {
      const { kind, size, step } = item.request;
      const fits = batch.length < capacity && kind === first.kind && size === first.size && (kind !== 'blocks' || step === first.step);
      if (fits) batch.push(item);
      return !fits;
    });
    running += 1;
    isAlone = needsAll;
    const start = performance.now();
    used.run(batch.map(item => item.request))
      .then(results => {
        if (used === generator && needsAll) learn(first, batch.length, performance.now() - start);
        // Those that came before it was known how long they take.
        while (waiting.length > 0 && isBusy(waiting[waiting.length - 1].request)) reply(waiting.pop()!, null);
        batch.forEach((item, i) => reply(item, results[i]));
      })
      .catch(() => batch.forEach(item => reply(item, null)))
      .finally(() => {
        running -= 1;
        isAlone = false;
        const rest = isSlow(first) ? Math.min(MAX_REST, performance.now() - start) : 0;
        if (rest > 0) {
          isResting = true;
          setTimeout(() => {
            isResting = false;
            pump();
          }, rest);
        }
        pump();
      });
  }
}

function listen(port: MessagePort) {
  port.onmessage = ({ data }: MessageEvent<GpuMessage>) => {
    const item = { port, id: data.id, request: data.request };
    if (data.epoch !== epoch) reply(item, null);
    else if (isStarting || generator?.isPending(data.request)) early.push(item);
    else accept(item);
  };
}

/** Whether a slow graphics card has enough to do already. */
const isBusy = (request: GpuRequest) => isSlow(request) && waiting.length > MAX_BACKLOG;

function accept(item: Waiting) {
  if (!generator?.can(item.request) || isBusy(item.request)) {
    reply(item, null);
    return;
  }
  waiting.push(item);
  pump();
}

/** Deals with those that came early, as far as that is possible by now. */
function acceptEarly(isLate = false) {
  early.splice(0).forEach(item => (!isLate && generator?.isPending(item.request) ? early.push(item) : accept(item)));
}

self.onmessage = async ({ data, ports }: MessageEvent<WorkerRequest | { type: 'connect' }>) => {
  if (data.type === 'connect') listen(ports[0]);
  if (data.type !== 'init') return;
  const own = (epoch = data.epoch);
  // Those of the old world, too: the new one may not be able to answer them, and nothing would get past them.
  [...early.splice(0), ...waiting.splice(0)].forEach(item => reply(item, null));
  generator?.dispose();
  generator = null;
  paces.clear();
  isStarting = false;
  if (data.world.config.engine) return;
  isStarting = true;
  try {
    const opened = await (device ??= openDevice());
    if (!opened || own !== epoch) return;
    generator = new GpuGenerator(opened, data.world.config, BigInt(data.seed));
    generator.onProgress = () => { if (own === epoch) acceptEarly(); };
    setTimeout(() => { if (own === epoch) acceptEarly(true); }, PATIENCE);
  } catch (error) {
    console.info('The graphics card is not used:', error);
  }
  if (own !== epoch) return;
  isStarting = false;
  acceptEarly();
};
