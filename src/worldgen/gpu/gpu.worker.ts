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

let epoch = -1;
let generator: GpuGenerator | null = null;
let waiting: Waiting[] = [];
/** Those that came before the graphics card was ready. */
let early: Waiting[] = [];
let isStarting = false;
let running = 0;
let device: Promise<GPUDevice | null> | undefined;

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
  while (running < MAX_RUNNING && waiting.length > 0) {
    const used = generator;
    const first = waiting[0].request;
    if (!used) {
      waiting.splice(0).forEach(item => reply(item, null));
      return;
    }
    const capacity = used.capacity(first);
    const batch: Waiting[] = [];
    waiting = waiting.filter(item => {
      const { kind, size, step } = item.request;
      const fits = batch.length < capacity && kind === first.kind && size === first.size && (kind !== 'blocks' || step === first.step);
      if (fits) batch.push(item);
      return !fits;
    });
    running += 1;
    used.run(batch.map(item => item.request))
      .then(results => batch.forEach((item, i) => reply(item, results[i])))
      .catch(() => batch.forEach(item => reply(item, null)))
      .finally(() => {
        running -= 1;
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

function accept(item: Waiting) {
  if (!generator?.can(item.request)) {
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
