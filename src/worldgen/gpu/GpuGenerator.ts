/** Computes terrain on the graphics card, many tiles at a time. */
import { climateFunctions } from '../biomes.ts';
import { createGenerator, withoutCaves } from '../generator.ts';
import type { DimensionConfig } from '../types.ts';
import { COLUMN_VALUES, type GpuRequest } from './types.ts';
import { ShaderCompiler, type Shader } from './wgsl.ts';

const VOID = -32768;
const WORKGROUP = 64;
const MAX_TILES = 64;
/** Results of at most this many bytes are computed at once. */
const MAX_BYTES = 48 << 20;
/** Farther out, 32-bit numbers get too coarse. */
const MAX_COORDINATE = 4_000_000;

// TypeScript does not know these constants.
const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 };
const MAP_READ = 1;
const COMPUTE = 4;

/** Where results go. */
const OUTPUT = 3;

/** Compiling takes a while, but depends on neither seed nor place. */
const pipelines = new WeakMap<GPUDevice, Map<string, Promise<GPUComputePipeline>>>();

interface Kernel {
  pipeline: GPUComputePipeline;
  octaves: GPUBuffer;
  permutations: GPUBuffer;
  splines: GPUBuffer;
  /** Numbers per column. */
  stride: number;
}

export class GpuGenerator {
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly kernels = new Map<GpuRequest['kind'], Kernel>();

  /** Resolves once everything the graphics card can do is ready; some of it is sooner. */
  readonly ready: Promise<unknown>;
  /** Called whenever something got ready. */
  onProgress: () => void = () => {};
  private readonly compiling = new Set<GpuRequest['kind']>();

  constructor(device: GPUDevice, config: DimensionConfig, seed: bigint) {
    this.device = device;
    this.layout = device.createBindGroupLayout({
      entries: Array.from({ length: 5 }, (_, binding) => ({
        binding, visibility: COMPUTE, buffer: { type: binding === OUTPUT ? 'storage' : 'read-only-storage' },
      })),
    });
    const report = (error: unknown) => console.info('Not on the graphics card:', error);
    const pending: Promise<void>[] = [];
    const { warn } = console;
    // deepslate finds functions without caves odd, and says so dozens of times.
    console.warn = () => {};
    // deepslate only knows one world at a time, so everything up to the shader code happens at once.
    const prepare = (kind: GpuRequest['kind'], variant: DimensionConfig) => {
      try {
        const { randomState, cellHeight } = createGenerator(variant, seed);
        const rows = Math.floor(config.height / cellHeight) + 1;
        const firstRow = Math.floor(config.minY / cellHeight);
        const isColumns = kind === 'columns';
        const shader = new ShaderCompiler(rows, firstRow, cellHeight)
          .shader(randomState.router.finalDensity, isColumns ? climateFunctions(randomState) : []);
        const stride = isColumns ? COLUMN_VALUES : rows * shader.inners;
        if (stride === 0) return;
        const grid = { rows, firstRow, cellHeight };
        const code = isColumns ? columnsCode(shader, grid, config) : cornersCode(shader, grid);
        this.compiling.add(kind);
        pending.push(this.build(kind, shader, code, stride).catch(report).then(() => {
          this.compiling.delete(kind);
          this.onProgress();
        }));
      } catch (error) {
        report(error);
      }
    };
    if (config.fluid !== 'none' && !config.hasCeiling) prepare('columns', withoutCaves(config));
    prepare('corners', config);
    console.warn = warn;
    this.ready = Promise.all(pending);
  }

  private async build(kind: GpuRequest['kind'], shader: Shader, code: string, stride: number) {
    const { device } = this;
    let known = pipelines.get(device);
    if (!known) pipelines.set(device, (known = new Map()));
    let compiling = known.get(code);
    if (!compiling) {
      const module = device.createShaderModule({ code });
      compiling = device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module, entryPoint: 'main' },
      });
      known.set(code, compiling);
    }
    const pipeline = await compiling;
    const upload = (data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) => {
      const buffer = device.createBuffer({ size: Math.max(32, data.byteLength), usage: USAGE.STORAGE | USAGE.COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    this.kernels.set(kind, { pipeline, stride, octaves: upload(shader.octaves), permutations: upload(shader.permutations), splines: upload(shader.splines) });
  }

  /** Whether it is not known yet what `can` will say. */
  isPending({ kind }: GpuRequest): boolean {
    return this.compiling.has(kind);
  }

  can({ kind, x0, z0, step, size }: GpuRequest): boolean {
    const reach = Math.max(Math.abs(x0), Math.abs(z0), Math.abs(x0 + size * step), Math.abs(z0 + size * step));
    return this.kernels.has(kind) && reach < MAX_COORDINATE && this.bytes(kind, size) <= MAX_BYTES;
  }

  private bytes(kind: GpuRequest['kind'], size: number): number {
    return size * size * this.kernels.get(kind)!.stride * 4;
  }

  /** How many requests like this one can be computed at once. */
  capacity({ kind, size }: GpuRequest): number {
    return Math.max(1, Math.min(MAX_TILES, Math.floor(MAX_BYTES / this.bytes(kind, size))));
  }

  /** All requests must be of the same kind and size. */
  async run(requests: GpuRequest[]): Promise<Float32Array<ArrayBuffer>[]> {
    const { device } = this;
    const { kind, size } = requests[0];
    const { pipeline, octaves, permutations, splines } = this.kernels.get(kind)!;
    const bytes = this.bytes(kind, size);
    const total = bytes * requests.length;
    const tiles = device.createBuffer({ size: requests.length * 16, usage: USAGE.STORAGE | USAGE.COPY_DST });
    device.queue.writeBuffer(tiles, 0, new Int32Array(requests.flatMap(({ x0, z0, step }) => [x0, z0, step, size])));
    const output = device.createBuffer({ size: total, usage: USAGE.STORAGE | USAGE.COPY_SRC });
    const staging = device.createBuffer({ size: total, usage: USAGE.MAP_READ | USAGE.COPY_DST });
    try {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: this.layout,
        entries: [octaves, permutations, tiles, output, splines].map((buffer, binding) => ({ binding, resource: { buffer } })),
      }));
      pass.dispatchWorkgroups(Math.ceil((size * size) / WORKGROUP), requests.length);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, staging, 0, total);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(MAP_READ);
      const mapped = staging.getMappedRange();
      return requests.map((_, i) => new Float32Array(mapped.slice(i * bytes, (i + 1) * bytes)));
    } finally {
      tiles.destroy();
      output.destroy();
      staging.destroy();
    }
  }

  dispose() {
    for (const { octaves, permutations, splines } of this.kernels.values()) {
      octaves.destroy();
      permutations.destroy();
      splines.destroy();
    }
    this.kernels.clear();
  }
}

interface Rows {
  rows: number;
  firstRow: number;
  cellHeight: number;
}

const repeat = (count: number, of: (k: number) => string, separator = '\n') =>
  Array.from({ length: count }, (_, k) => of(k)).join(separator);

function mainCode(stride: number, body: string): string {
  return `
@group(0) @binding(2) var<storage, read> tiles: array<vec4i>;
@group(0) @binding(3) var<storage, read_write> output: array<f32>;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u) {
  let tile = tiles[id.y];
  let size = u32(tile.w);
  if (id.x >= size * size) { return; }
  ONE = min(size, 1u);
  X = f32(tile.x + i32(id.x % size) * tile.z);
  Z = f32(tile.y + i32(id.x / size) * tile.z);
  let base = (id.y * size * size + id.x) * ${stride}u;
  setup();
${body}
}`;
}

function cornersCode({ code, inners }: Shader, { rows, firstRow, cellHeight }: Rows): string {
  return code + mainCode(rows * inners, `
  for (var row = 0; row < ${rows} * i32(ONE); row++) {
    let y = f32((row + ${firstRow}) * ${cellHeight});
    let at = base + u32(row) * ${inners}u;
    inner(y);
${repeat(inners, k => `    output[at + ${k}u] = INNER${k};`)}
  }`);
}

function columnsCode({ code, inners, isMonotonic }: Shader, { rows, firstRow, cellHeight }: Rows, { fluid, seaLevel }: DimensionConfig): string {
  const flood = fluid === 'water' ? seaLevel : VOID;
  const values = (name: string) => repeat(inners, k => `, ${name}${k}`, '');
  return code + mainCode(COLUMN_VALUES, `
  var top = ${VOID}.0;
  // At first looks for where there could be ground at most, which needs none of the expensive noise.
  LOOSE = ${isMonotonic};
  var hasHigh = false;
${repeat(inners, k => `  var high${k} = 0.0;`)}
  for (var row = ${rows - 1}; row >= 0 && top == ${VOID}.0; row--) {
    let y0 = f32((row + ${firstRow}) * ${cellHeight});
    inner(y0);
${repeat(inners, k => `    let low${k} = INNER${k};`)}
    if (LOOSE) {
      if (outer(y0${values('low')}) > 0.0) {
        LOOSE = false;
        row = min(row + 2, ${rows});
      }
      continue;
    }
    if (hasHigh) {
      for (var dy = ${cellHeight - 1} * i32(ONE); dy >= 0; dy--) {
        let t = f32(dy) / ${cellHeight}.0;
${repeat(inners, k => `        let v${k} = mix(low${k}, high${k}, t);`)}
        if (outer(y0 + f32(dy)${values('v')}) > 0.0) { top = y0 + f32(dy) + 1.0; break; }
      }
    }
    hasHigh = true;
${repeat(inners, k => `    high${k} = low${k};`)}
  }
  let y = floor(max(top, ${flood}.0) / 4.0) * 4.0;
  extra(y);
  output[base] = top;
${repeat(COLUMN_VALUES - 1, k => `  output[base + ${k + 1}u] = EXTRA${k};`)}`);
}
