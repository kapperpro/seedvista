/** Finds surfaces like `SurfaceFinder.scanCell`, with the same results, but in WebAssembly: about twice as fast. */
import type { CompiledDensity } from '../compileDensity.ts';
import { FastBlendedNoise, FastNormalNoise, GX, GY, GZ, type Octave } from '../fastNoise.ts';
import { KERNEL } from './kernel.ts';
import { parse, type Program } from './parse.ts';
import { translate } from './translate.ts';

interface Exports {
  reset(corner: number, x: number, z: number): void;
  select(corner: number): void;
  G_extra(index: number, y: number): number;
  scanCell$i(
    count: number, corners: number, cellX: number, cellZ: number, hasRuns: number, stepY: number, maxDepth: number,
    topRow: number, layer: number, hasRoof: number, isCarved: number,
  ): number;
}

export interface ScannerOptions {
  minY: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  rows: number;
  firstRow: number;
}

export interface CellScan {
  /** Numbers of the corners around the cell. */
  corners: number[];
  cellX: number;
  cellZ: number;
  /** Per column its place in `tops` and `runs`, and where it is. */
  index: number[];
  xs: number[];
  zs: number[];
  tops: Int16Array;
  runs: number[][] | null;
  stepY: number;
  maxDepth: number;
  topRow: number;
  layer: number | null;
  /** Begin in the roof. */
  hasRoof: boolean;
}

const PAGE = 65536;
/** Bytes per octave, and per one at Y = 0. */
const OCTAVE = 280;
const FLAT_OCTAVE = 784 + 256 * 32;
const COLUMN = 32;
/** Higher than any world. */
const NO_LAYER = 1 << 20;

let kernel: Program | undefined;

export class WasmScanner {
  private readonly memory = new WebAssembly.Memory({ initial: 1 });
  private bytes!: Uint8Array;
  private integers!: Int32Array;
  private floats!: Float64Array;
  /** First free address. */
  private end = 1024;
  private readonly code: Exports;
  private readonly cornerSize: number;
  private readonly cornersAt: number;
  private readonly columnsAt: number;
  private readonly logAt: number;
  /** Where the corner columns begin. After them come the bits of what was carved. */
  private readonly poolAt: number;
  /** Address of the carved bits, and bytes per column, or 0. */
  private carvedAt = 0;
  private carvedStride = 0;

  /** Throws if the browser or the translation does not support something. */
  constructor(density: CompiledDensity, { minY, height, cellWidth, cellHeight, rows, firstRow }: ScannerOptions) {
    const { inners, flatSize, blendedSize, blockFlatSize, source, helpers, runtime } = density;
    this.view();
    const gradients = this.allocate(16 * 32);
    for (let i = 0; i < 16; i += 1) this.floats.set([GX[i], GY[i], GZ[i]], gradients / 8 + i * 4);
    const helperPlaces = helpers.map((helper, index) => {
      if (helper instanceof FastNormalNoise) return { kind: 'normal', address: this.addNormal(helper) };
      if (helper instanceof FastBlendedNoise) return { kind: 'blended', address: this.addBlended(helper) };
      return { kind: 'other', address: index };
    });

    const blended = 16 + flatSize * 8;
    const values = blended + blendedSize * 8;
    this.cornerSize = values + rows * inners * 8;
    const columns = cellWidth * cellWidth;
    this.cornersAt = this.allocate(4 * 4);
    this.columnsAt = this.allocate(columns * COLUMN);
    // At most one end of a run per block, and those at the bottom.
    this.logAt = this.allocate(columns * (height + 4) * 8);
    const constants: Record<string, number> = {
      GRADIENTS$i: gradients, CORNERS$i: this.cornersAt, COLUMNS$i: this.columnsAt, LOG$i: this.logAt,
      BLENDED$i: blended, VALUES$i: values, CORNER$i: this.cornerSize, INNERS$i: inners,
      FIRST_ROW$i: firstRow, CELL_HEIGHT$i: cellHeight, CELL_WIDTH$i: cellWidth, MIN_Y$i: minY, HEIGHT$i: height,
      STATES$i: this.allocate(columns), INTERPOLATED$i: this.allocate(inners * 24),
      B: this.allocate(blockFlatSize * 8),
    };
    for (const name of ['CELL_LOW$i', 'CELL_HIGH$i', 'ROW_LOW$i', 'ROW_HIGH$i']) constants[name] = this.allocate(inners * 8);
    this.poolAt = this.end;

    const bytes = translate({
      source,
      kernel: (kernel ??= parse(KERNEL)),
      helpers: helperPlaces,
      constants,
      imports: [{ name: 'R_endIslands', floats: 2 }, { name: 'R_generic', floats: 3 }],
      exports: ['reset', 'select', 'G_extra', 'scanCell$i'],
    });
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
      env: {
        memory: this.memory,
        R_endIslands: (index: number, x: number, z: number) => runtime.endIslands(helpers[index] as never, x, z),
        R_generic: (index: number, x: number, y: number, z: number) => runtime.generic(helpers[index] as never, x, y, z),
      },
    });
    this.code = exports as unknown as Exports;
  }

  /** Makes room for a number of corners, and takes over what was dug out of the columns, if anything. */
  prepare(corners: number, carved: { words: Uint32Array; stride: number } | null) {
    this.carvedAt = this.poolAt + corners * this.cornerSize;
    this.carvedStride = carved ? carved.stride * 4 : 0;
    this.reserve(this.carvedAt + (carved ? carved.words.byteLength : 0));
    if (carved) this.integers.set(carved.words, this.carvedAt / 4);
  }

  /** Puts a corner at a place and computes what does not depend on Y. */
  reset(corner: number, x: number, z: number) {
    this.code.reset(this.addressOf(corner), x, z);
  }

  /** Makes a corner the one `extra` is about. */
  select(corner: number) {
    this.code.select(this.addressOf(corner));
  }

  extra(index: number, y: number): number {
    return this.code.G_extra(index, y);
  }

  scanCell({ corners, cellX, cellZ, index, xs, zs, tops, runs, stepY, maxDepth, topRow, layer, hasRoof }: CellScan) {
    const { integers, floats, columnsAt, carvedAt, carvedStride } = this;
    const count = index.length;
    corners.forEach((corner, i) => { integers[this.cornersAt / 4 + i] = this.addressOf(corner); });
    for (let n = 0; n < count; n += 1) {
      const at = columnsAt + n * COLUMN;
      floats[at / 8] = xs[n];
      floats[at / 8 + 1] = zs[n];
      integers[at / 4 + 7] = carvedAt + index[n] * carvedStride;
    }
    const logged = this.code.scanCell$i(
      count, corners.length, cellX, cellZ, Number(runs !== null), stepY, maxDepth,
      topRow, layer ?? NO_LAYER, Number(hasRoof), Number(carvedStride > 0),
    );
    for (let n = 0; n < count; n += 1) tops[index[n]] = integers[(columnsAt + n * COLUMN) / 4 + 6];
    if (!runs) return;
    for (let i = 0, at = this.logAt / 4; i < logged; i += 1, at += 2) runs[index[integers[at]]].push(integers[at + 1]);
  }

  private addressOf(corner: number): number {
    return this.poolAt + corner * this.cornerSize;
  }

  // ---- memory -----------------------------------------------------------------------------------------------------

  private view() {
    const { buffer } = this.memory;
    this.bytes = new Uint8Array(buffer);
    this.integers = new Int32Array(buffer);
    this.floats = new Float64Array(buffer);
  }

  private reserve(end: number) {
    const missing = end - this.memory.buffer.byteLength;
    if (missing <= 0) return;
    this.memory.grow(Math.ceil(missing / PAGE));
    this.view();
  }

  private allocate(size: number): number {
    const at = this.end;
    this.end = Math.ceil((at + size) / 16) * 16;
    this.reserve(this.end);
    return at;
  }

  private putOctave({ p, xo, yo, zo }: Octave, at: number) {
    this.bytes.set(p, at);
    this.floats.set([xo, yo, zo], (at + 256) / 8);
  }

  private addNormal(noise: FastNormalNoise): number {
    const { octaves, frequencies, amplitudes } = noise;
    const at = this.allocate(8 + octaves.length * 24);
    noise.flattened().forEach(({ p, lower, upper, xo, zo, gradients }, i) => {
      const octave = this.allocate(OCTAVE);
      this.putOctave(octaves[i], octave);
      const flat = this.allocate(FLAT_OCTAVE);
      this.bytes.set(p, flat);
      this.bytes.set(lower, flat + 256);
      this.bytes.set(upper, flat + 512);
      this.floats.set([xo, zo], (flat + 768) / 8);
      this.floats.set(gradients, (flat + 784) / 8);
      this.integers.set([octave, flat], (at + 8 + i * 24) / 4);
      this.floats.set([frequencies[i], amplitudes[i]], (at + 16 + i * 24) / 8);
    });
    this.integers[at / 4] = octaves.length;
    return at;
  }

  private addBlended({ main, min, max, xzMultiplier, yMultiplier, xzFactor, yFactor, smear }: FastBlendedNoise): number {
    if (main.length !== 8 || min.length !== 16 || max.length !== 16) throw new Error('Unusual blended noise');
    const at = this.allocate(40 + 40 * OCTAVE);
    this.floats.set([xzMultiplier, yMultiplier, xzFactor, yFactor, smear], at / 8);
    [...main, ...min, ...max].forEach((octave, i) => this.putOctave(octave, at + 40 + i * OCTAVE));
    return at;
  }
}
