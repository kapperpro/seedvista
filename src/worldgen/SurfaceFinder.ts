import type { DensityFunction } from 'deepslate/worldgen';
import { highestBelow, type BlockBits } from './BlockBits.ts';
import type { CarvedArea } from './carvers.ts';
import { compileDensity, type CompiledDensity, type Corner } from './compileDensity.ts';
import { WasmScanner } from './wasm/WasmScanner.ts';

/** Thin pieces that begin above this share of the height hang from the roof. */
const ROOF_SHARE = 0.68;
/** How many rows of cells to try to skip at once. */
const MAX_SPAN = 64;

/** Marks columns without terrain. */
export const VOID = -32768;

export interface SurfaceOptions {
  minY: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  /** Look for the first floor below the roof instead of the roof itself. */
  hasCeiling: boolean;
  /** Functions for `climate`. */
  climate?: DensityFunction[];
}

/** The terrain at all corners of the cells of an area, from the graphics card. */
export interface CornerValues {
  /** Per corner by z and x, then per row, then per inner function. */
  values: Float32Array;
}

export interface ScanOptions {
  /** Ignores everything above this Y, as if the world were cut open there. */
  layer?: number | null;
  /** What was dug out of the same columns. */
  carved?: CarvedArea | null;
  /** Called for every column once its surface is known. Only then, `climate` gives values near that column. */
  onColumn?: ((index: number, x: number, z: number, top: number) => void) | null;
  /** What to use instead of computing it. */
  corners?: CornerValues | null;
  /** The same, but with all solid blocks known already. */
  blocks?: BlockBits | null;
}

export interface RunOptions extends ScanOptions {
  /** Looks at every nth block vertically. Capped by the height of a noise cell. */
  stepY: number;
  /** Everything deeper below the surface than this counts as solid. */
  maxDepth: number;
}

/** Finds the surface (lowest non-solid Y above ground) of block columns, scanning down from the top. */
export class SurfaceFinder {
  private readonly options: SurfaceOptions;
  private readonly rows: number;
  private readonly firstRow: number;
  private readonly density: CompiledDensity;
  private readonly cornerPool: Corner[] = [];
  /** Does the same in less time. Null if that is impossible here, undefined until it is needed. */
  private scanner: WasmScanner | null | undefined;
  /** Whether `climate` has to ask it. */
  private isScannerActive = false;

  // Bounds of the inner functions: scratch for one corner row, and the union over a cell.
  private readonly rowLow: Float64Array;
  private readonly rowHigh: Float64Array;
  private readonly cellLow: Float64Array;
  private readonly cellHigh: Float64Array;

  // Inner functions at the bottom and top of the current cell, in the current column.
  private readonly lowLevels: Float64Array;
  private readonly highLevels: Float64Array;
  private readonly levelStamps: Float64Array;
  private stamp = 0;

  // The cell and block being evaluated, read by `interpolate`.
  private corners: Corner[] = [];
  private row = 0;
  private tx = 0;
  private ty = 0;
  private tz = 0;
  private layer: number | null = null;
  private carved: ScanOptions['carved'] = null;
  private stepY = 1;
  /** Row in which the previous cell had its first ground. */
  private lastGround = 0;
  private maxDepth = Infinity;
  private known: CornerValues | null = null;
  /** Where to put the solid runs of each column, if those are wanted. */
  private runs: number[][] | null = null;

  constructor(root: DensityFunction, options: SurfaceOptions) {
    this.options = options;
    const { minY, height, cellHeight } = options;
    this.firstRow = Math.floor(minY / cellHeight);
    this.rows = Math.floor(height / cellHeight) + 1;
    this.density = compileDensity(
      root,
      { rows: this.rows, firstRow: this.firstRow, cellHeight },
      k => this.interpolate(k),
      options.climate,
    );
    const { inners } = this.density;
    this.rowLow = new Float64Array(inners);
    this.rowHigh = new Float64Array(inners);
    this.cellLow = new Float64Array(inners);
    this.cellHigh = new Float64Array(inners);
    this.lowLevels = new Float64Array(inners);
    this.highLevels = new Float64Array(inners);
    this.levelStamps = new Float64Array(inners);
  }

  /**
   * Samples `size` × `size` columns, `step` blocks apart, starting at (x0, z0), which must be multiples of `step`.
   * Row-major (z, x).
   */
  sample(x0: number, z0: number, step: number, size: number, options: ScanOptions = {}): Int16Array {
    const { layer = null, carved = null, onColumn = null, corners = null, blocks = null } = options;
    this.isScannerActive = false;
    this.known = corners;
    this.runs = null;
    this.stepY = 1;
    this.maxDepth = Infinity;
    if (blocks) return this.read(x0, z0, step, size, blocks, options);
    return this.scan(x0, z0, step, size, layer, carved, onColumn);
  }

  /**
   * Like `sample`, but finds all solid runs of each column, including those below overhangs and caves:
   * from the top down, the upper (exclusive) and lower Y of each.
   */
  sampleRuns(
    x0: number, z0: number, step: number, size: number, options: RunOptions,
  ): { tops: Int16Array; runs: number[][] } {
    const { layer = null, carved = null, onColumn = null, corners = null, blocks = null, stepY, maxDepth } = options;
    this.isScannerActive = false;
    this.known = corners;
    const runs = Array.from({ length: size * size }, () => [] as number[]);
    this.runs = runs;
    this.stepY = Math.min(stepY, this.options.cellHeight);
    this.maxDepth = maxDepth;
    if (blocks) return { tops: this.read(x0, z0, step, size, blocks, options), runs };
    return { tops: this.scan(x0, z0, step, size, layer, carved, onColumn), runs };
  }

  /** The value of a climate function, see `onColumn`, at the north-western corner of the column's cell. */
  climate(index: number, y: number): number {
    return this.isScannerActive ? this.scanner!.extra(index, y) : this.density.extra(index, y);
  }

  private createScanner(): WasmScanner | null {
    const { minY, height, cellWidth, cellHeight } = this.options;
    const { rows, firstRow } = this;
    try {
      return new WasmScanner(this.density, { minY, height, cellWidth, cellHeight, rows, firstRow });
    } catch (error) {
      console.warn('Terrain is computed without WebAssembly, which takes longer.', error);
      return null;
    }
  }

  private scan(
    x0: number, z0: number, step: number, size: number, layer: number | null, carved: ScanOptions['carved'],
    onColumn: ScanOptions['onColumn'],
  ): Int16Array {
    this.layer = layer;
    this.carved = carved;
    const tops = new Int16Array(size * size).fill(VOID);
    const w = this.options.cellWidth;
    const scanner = this.known ? null : (this.scanner ??= this.scanner === null ? null : this.createScanner());
    this.isScannerActive = scanner !== null;
    /** Corners go by their number in the pool. */
    const reset = (number: number, x: number, z: number, index: number) => {
      if (scanner) scanner.reset(number, x, z);
      else this.resetCorner((this.cornerPool[number] ??= this.createCorner()), x, z, index);
    };
    const scanCell = (numbers: number[], cellX: number, cellZ: number, index: number[], xs: number[], zs: number[]) => {
      if (!scanner) {
        this.scanCell(numbers.map(number => this.cornerPool[number]), cellX, cellZ, index, xs, zs, tops);
        return;
      }
      const { runs, stepY, maxDepth } = this;
      const hasRoof = this.options.hasCeiling && layer === null;
      scanner.scanCell({
        corners: numbers, cellX, cellZ, index, xs, zs, tops, runs, stepY, maxDepth, topRow: this.topRow(), layer, hasRoof,
      });
      if (hasRoof && runs) this.dropAllHanging(index, tops, runs);
    };
    const select = (number: number) => {
      if (scanner) scanner.select(number);
      else {
        this.density.select(this.cornerPool[number]);
        if (this.known) this.density.setup();
      }
    };

    if (step % w === 0) {
      // Every column is a cell corner, so there is nothing to interpolate sideways.
      scanner?.prepare(1, carved?.bits ?? null);
      for (let j = 0; j < size; j += 1) {
        for (let i = 0; i < size; i += 1) {
          const x = x0 + i * step;
          const z = z0 + j * step;
          reset(0, x, z, j * size + i);
          scanCell([0], x, z, [j * size + i], [x], [z]);
          if (onColumn) {
            select(0);
            onColumn(j * size + i, x, z, tops[j * size + i]);
          }
        }
      }
      return tops;
    }

    const firstX = Math.floor(x0 / w);
    const firstZ = Math.floor(z0 / w);
    const cellsX = Math.floor((x0 + (size - 1) * step) / w) - firstX + 1;
    const cellsZ = Math.floor((z0 + (size - 1) * step) / w) - firstZ + 1;
    scanner?.prepare((cellsX + 1) * (cellsZ + 1), carved?.bits ?? null);
    for (let j = 0; j <= cellsZ; j += 1) {
      for (let i = 0; i <= cellsX; i += 1) {
        const number = j * (cellsX + 1) + i;
        reset(number, (firstX + i) * w, (firstZ + j) * w, number);
      }
    }
    const groups = Array.from({ length: cellsX * cellsZ }, () => ({
      index: [] as number[],
      xs: [] as number[],
      zs: [] as number[],
    }));
    for (let j = 0; j < size; j += 1) {
      for (let i = 0; i < size; i += 1) {
        const x = x0 + i * step;
        const z = z0 + j * step;
        const group = groups[(Math.floor(z / w) - firstZ) * cellsX + Math.floor(x / w) - firstX];
        group.index.push(j * size + i);
        group.xs.push(x);
        group.zs.push(z);
      }
    }
    groups.forEach(({ index, xs, zs }, cell) => {
      const i = cell % cellsX;
      const j = Math.floor(cell / cellsX);
      const at = j * (cellsX + 1) + i;
      scanCell([at, at + 1, at + cellsX + 1, at + cellsX + 2], (firstX + i) * w, (firstZ + j) * w, index, xs, zs);
      if (!onColumn) return;
      select(at);
      index.forEach((column, n) => onColumn(column, xs[n], zs[n], tops[column]));
    });
    return tops;
  }

  /** Finds the same as `scan`, but knowing which blocks are solid. */
  private read(x0: number, z0: number, step: number, size: number, blocks: BlockBits, { layer = null, carved = null, onColumn = null }: ScanOptions): Int16Array {
    const { cellWidth: w, hasCeiling, minY, height } = this.options;
    const { runs, stepY, maxDepth } = this;
    const { stride } = blocks;
    const tops = new Int16Array(size * size).fill(VOID);
    const column = new Uint32Array(stride);
    const dug = carved?.bits;
    const middle = (stepY - 1) >> 1;
    // The lowest bit of every `stepY`.
    let firsts = 0;
    for (let bit = 0; bit < 32; bit += stepY) firsts |= 1 << bit;
    const ceiling = layer === null ? height : Math.min(height, layer + 1 - minY);

    for (let index = 0; index < size * size; index += 1) {
      const start = index * stride;
      for (let n = 0; n < stride; n += 1) {
        let word = blocks.words[start + n];
        if (dug) word &= ~dug.words[start + n];
        if (stepY > 1) {
          word = (word >>> middle) & firsts;
          word = (word << stepY) - word;
        }
        column[n] = word;
      }
      let from = ceiling;
      if (hasCeiling && layer === null) {
        from = highestBelow(column, from, -1);
        if (from < 0) {
          tops[index] = minY + height; // solid from floor to roof
          runs?.[index].push(minY + height, minY);
          continue;
        }
      }
      let top = highestBelow(column, from) + 1;
      if (top === 0) continue;
      tops[index] = minY + top;
      if (!runs) continue;
      const run = runs[index];
      /** Everything below counts as solid. */
      const limit = Math.ceil((top - maxDepth) / stepY) * stepY;
      while (top > 0) {
        const air = highestBelow(column, top, -1);
        if (air < limit || air < 0) {
          run.push(minY + top, minY);
          break;
        }
        run.push(minY + top, minY + air + 1);
        top = Math.max(limit, highestBelow(column, air) + 1);
      }
      if (hasCeiling && layer === null) {
        this.dropHanging(run);
        tops[index] = run[0];
      }
    }

    if (onColumn) {
      const corner = (this.cornerPool[0] ??= this.createCorner());
      corner.blended.fill(NaN);
      const cellsOf = (from: number) => {
        const cells: { at: number; columns: number[] }[] = [];
        for (let i = 0; i < size; i += 1) {
          const at = Math.floor((from + i * step) / w) * w;
          if (cells.at(-1)?.at !== at) cells.push({ at, columns: [] });
          cells.at(-1)!.columns.push(i);
        }
        return cells;
      };
      const cellsX = cellsOf(x0);
      for (const { at: z, columns: js } of cellsOf(z0)) {
        for (const { at: x, columns: is } of cellsX) {
          corner.x = x;
          corner.z = z;
          this.density.select(corner);
          this.density.setup();
          for (const j of js) for (const i of is) onColumn(j * size + i, x0 + i * step, z0 + j * step, tops[j * size + i]);
        }
      }
    }
    return tops;
  }

  /** The highest row to look at. */
  private topRow(): number {
    const { layer } = this;
    const last = this.rows - 2;
    return layer === null ? last : Math.min(last, Math.floor(layer / this.options.cellHeight) - this.firstRow);
  }

  private dropAllHanging(index: number[], tops: Int16Array, runs: number[][]) {
    for (const column of index) {
      this.dropHanging(runs[column]);
      tops[column] = runs[column][0] ?? tops[column];
    }
  }

  /** Without the roof, what hung from it would float in the air. */
  private dropHanging(run: number[]) {
    const { minY, height } = this.options;
    while (run.length >= 4 && run[0] > minY + height * ROOF_SHARE && run[0] - run[1] < 16 && run[1] - run[2] >= 4) run.splice(0, 2);
  }

  private createCorner(): Corner {
    const { flatSize, blendedSize, inners } = this.density;
    return {
      x: 0,
      z: 0,
      flat: new Float64Array(flatSize),
      blended: new Float64Array(blendedSize),
      values: new Float64Array(this.rows * inners),
    };
  }

  private resetCorner(corner: Corner, x: number, z: number, index: number) {
    corner.x = x;
    corner.z = z;
    if (this.known) {
      const { length } = corner.values;
      corner.values.set(this.known.values.subarray(index * length, (index + 1) * length));
      corner.blended.fill(NaN);
      return;
    }
    corner.blended.fill(NaN);
    corner.values.fill(NaN);
    this.density.select(corner);
    this.density.setup();
  }

  private value(corner: Corner, k: number, row: number): number {
    const at = row * this.density.inners + k;
    let value = corner.values[at];
    if (value !== value) {
      this.density.select(corner);
      value = corner.values[at] = this.density.inner(k, row);
    }
    return value;
  }

  /** Interpolates inner function `k` sideways, at the lower edge of a row. */
  private level(k: number, row: number): number {
    const { corners, tx, tz } = this;
    let north = this.value(corners[0], k, row);
    if (tx !== 0) north += tx * (this.value(corners[1], k, row) - north);
    if (tz === 0) return north;
    let south = this.value(corners[2], k, row);
    if (tx !== 0) south += tx * (this.value(corners[3], k, row) - south);
    return north + tz * (south - north);
  }

  private interpolate(k: number): number {
    // All blocks of a column within a cell lie between the same two values.
    if (this.levelStamps[k] !== this.stamp) {
      this.levelStamps[k] = this.stamp;
      this.lowLevels[k] = this.level(k, this.row);
      this.highLevels[k] = NaN;
    }
    const low = this.lowLevels[k];
    if (this.ty === 0) return low;
    let high = this.highLevels[k];
    if (high !== high) this.highLevels[k] = high = this.level(k, this.row + 1);
    return low + this.ty * (high - low);
  }

  /** Whether the cells in rows `from` to `to` are certainly all air (-1) or all solid (1), judged by cheap bounds. */
  private signOf(from: number, to: number): number {
    const { density, cellLow, cellHigh, rowLow, rowHigh, corners } = this;
    const { cellHeight } = this.options;
    cellLow.fill(Infinity);
    cellHigh.fill(-Infinity);
    for (const corner of corners) {
      density.select(corner);
      density.innerBounds(from, to + 1, rowLow, rowHigh);
      this.includeRow();
    }
    return density.outerSign((from + this.firstRow) * cellHeight, (to + 1 + this.firstRow) * cellHeight - 1, cellLow, cellHigh);
  }

  /** The same for a single row, judged by all values at its corners. */
  private signOfKnownRow(row: number): number {
    const { density, cellLow, cellHigh, corners } = this;
    const { cellHeight } = this.options;
    const { inners } = density;
    for (let k = 0; k < inners; k += 1) {
      let low = Infinity;
      let high = -Infinity;
      for (let c = 0; c < corners.length; c += 1) {
        const { values } = corners[c];
        const a = values[row * inners + k];
        const b = values[(row + 1) * inners + k];
        low = Math.min(low, a, b);
        high = Math.max(high, a, b);
      }
      cellLow[k] = low;
      cellHigh[k] = high;
    }
    const y = (row + this.firstRow) * cellHeight;
    return density.outerSign(y, y + cellHeight - 1, cellLow, cellHigh);
  }

  private includeRow() {
    const { cellLow, cellHigh, rowLow, rowHigh } = this;
    for (let k = 0; k < cellLow.length; k += 1) {
      // Math.min/max pass NaN on, which counts as "not certain".
      cellLow[k] = Math.min(cellLow[k], rowLow[k]);
      cellHigh[k] = Math.max(cellHigh[k], rowHigh[k]);
    }
  }

  /** Like `signOf` for a single row, but tries harder. */
  private signOfRow(row: number): number {
    const { density, cellLow, cellHigh, rowLow, rowHigh, corners } = this;
    const { cellHeight } = this.options;
    const y0 = (row + this.firstRow) * cellHeight;
    const y1 = y0 + cellHeight - 1;
    let sign = 0;
    if (density.blendedSize > 0) {
      sign = this.signOf(row, row);
      if (sign !== 0) return sign;
      cellLow.fill(Infinity);
      cellHigh.fill(-Infinity);
      for (const corner of corners) {
        density.select(corner);
        for (let r = row; r <= row + 1; r += 1) {
          density.innerBoundsTight(r, rowLow, rowHigh);
          this.includeRow();
        }
      }
      sign = density.outerSign(y0, y1, cellLow, cellHigh);
      if (sign !== 0) return sign;
    }

    // Last resort: the true values of the first inner function, in practice the terrain itself.
    if (density.inners === 0) return 0;
    let low = Infinity;
    let high = -Infinity;
    for (const corner of corners) {
      for (let r = row; r <= row + 1; r += 1) {
        const value = this.value(corner, 0, r);
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    cellLow[0] = low;
    cellHigh[0] = high;
    return density.outerSign(y0, y1, cellLow, cellHigh);
  }

  private scanCell(
    corners: Corner[], cellX: number, cellZ: number, index: number[], xs: number[], zs: number[], tops: Int16Array,
  ) {
    const { cellWidth, cellHeight, hasCeiling, minY, height } = this.options;
    const { density, layer, carved, stepY, maxDepth, runs } = this;
    this.corners = corners;
    const count = index.length;
    let remaining = count;
    // Per column: 0 = in the roof, 1 = in air, 2 = in the ground, 3 = done.
    const state = new Uint8Array(count).fill(hasCeiling && layer === null ? 0 : 1);
    /** Below this Y everything counts as solid. */
    const limits = new Float64Array(count).fill(-Infinity);
    const middle = (stepY - 1) >> 1;

    // Whole stretches of sky or rock are skipped at once, longer ones after each success.
    let span = MAX_SPAN;
    let first = true;
    let isSky = true;
    for (let row = this.topRow(); row >= 0 && remaining > 0; row -= 1) {
      let sign = 0;
      let bottomRow = row;
      if (this.known) sign = this.signOfKnownRow(row);
      else if (first) {
        // The ground is mostly about as high as in the previous cell.
        first = false;
        const guess = this.lastGround + 2;
        if (guess <= row) {
          sign = this.signOf(guess, row);
          if (sign !== 0) {
            bottomRow = guess;
            span = 1;
          }
        }
      }
      while (span > 1 && sign === 0 && !this.known) {
        bottomRow = Math.max(0, row - span + 1);
        sign = this.signOf(bottomRow, row);
        if (sign === 0) span >>= 1;
      }
      if (sign === 0 && !this.known) {
        bottomRow = row;
        sign = this.signOfRow(row);
      }
      if (sign !== 0) span = Math.min(MAX_SPAN, span * 2);
      // Inside the ground, where nothing is dug out, there is nothing to see.
      if (sign > 0 && !carved && runs && state.every(s => s !== 1)) {
        row = bottomRow;
        const y = (row + this.firstRow) * cellHeight;
        for (let n = 0; n < count; n += 1) {
          if (state[n] !== 2 || y >= limits[n]) continue;
          runs[index[n]].push(minY);
          state[n] = 3;
          remaining -= 1;
        }
        continue;
      }
      if (sign > 0) bottomRow = row;
      if (sign >= 0 && isSky) {
        isSky = false;
        this.lastGround = row;
      }
      this.row = row;
      const y0 = (row + this.firstRow) * cellHeight;
      if (sign < 0) {
        row = bottomRow;
        for (let n = 0; n < count; n += 1) {
          if (state[n] === 0) state[n] = 1;
          else if (state[n] === 2) {
            runs![index[n]].push(y0 + cellHeight);
            state[n] = 1;
          }
        }
        continue;
      }
      const topDy = layer === null ? cellHeight - 1 : Math.min(cellHeight - 1, layer - y0);
      for (let n = 0; n < count; n += 1) {
        if (state[n] === 3) continue;
        const x = xs[n];
        const z = zs[n];
        this.tx = (x - cellX) / cellWidth;
        this.tz = (z - cellZ) / cellWidth;
        this.stamp += 1;
        for (let dy = topDy - (topDy % stepY); dy >= 0; dy -= stepY) {
          if (y0 + dy < limits[n]) {
            const run = runs![index[n]];
            if (state[n] === 1) run.push(y0 + dy + stepY);
            run.push(minY);
            state[n] = 3;
            remaining -= 1;
            break;
          }
          this.ty = (dy + middle) / cellHeight;
          const y = y0 + dy + middle;
          const solid = density.outer(x, y, z) > 0 && !carved?.has(x, y, z);
          if (solid) {
            if (state[n] !== 1) continue;
            const top = Math.min(y0 + dy + stepY, layer === null ? Infinity : layer + 1);
            const isFirst = tops[index[n]] === VOID;
            if (isFirst) tops[index[n]] = top;
            if (!runs) {
              state[n] = 3;
              remaining -= 1;
              break;
            }
            if (isFirst) limits[n] = top - maxDepth;
            runs[index[n]].push(top);
            state[n] = 2;
          } else if (state[n] === 0) state[n] = 1;
          else if (state[n] === 2) {
            runs![index[n]].push(y0 + dy + stepY);
            state[n] = 1;
          }
        }
      }
    }

    for (let n = 0; n < count; n += 1) {
      if (state[n] === 0) {
        tops[index[n]] = minY + height; // solid from floor to roof
        runs?.[index[n]].push(minY + height, minY);
      } else if (state[n] === 2) runs![index[n]].push(minY);
    }
    if (hasCeiling && layer === null && runs) this.dropAllHanging(index, tops, runs);
  }
}
