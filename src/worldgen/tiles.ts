import { BiomeSampler } from './biomes.ts';
import { CaveCarver } from './carvers.ts';
import { createGenerator, withoutCaves, type Generator } from './generator.ts';
import { blockAt, ENGINE_COLUMNS, type EngineColumns } from './engine.ts';
import { COLUMN_VALUES, type GpuData, type GpuRequest } from './gpu/types.ts';
import { BlockBits } from './BlockBits.ts';
import { hash } from './hash.ts';
import { DELTA_BIOME, deltaFeatures, editRuns, END_REACH, endPillars, endSpans, type Span } from './landmarks.ts';
import { buildColorTable, themeFor, toLinear, type Theme } from './palette.ts';
import { VOID } from './SurfaceFinder.ts';
import { isFrozen, SurfaceRules, UNKNOWN_BIOME } from './surfaceRules.ts';
import { TREE_CELL, treeBoxes, TreePlanter, type Tree } from './trees.ts';
import {
  TILE_SAMPLES, type BlockLook, type MapTile, type MeshTile, type QuadData, type Rgb, type TileId, type TileKind, type Tint,
  type TreeKind, type World,
} from './types.ts';

const N = TILE_SAMPLES;
/** Up to this level trees are modelled one by one; above, whole columns turn into canopy. */
const MAX_TREE_LEVEL = 1;
const CANOPY_HEIGHT = 5;
/** Up to this level caves are carved; farther away they could not be told apart. */
const MAX_CARVED_LEVEL = 1;
/** Up to this level caves and overhangs are looked for below the surface. */
const MAX_CAVE_LEVEL = 1;
/** Walls deeper below the surface than this throw no shadows. */
const CAVE_DEPTH = 24;
/** Caves this close to the bottom of the overworld are filled with lava. */
const CAVE_LAVA_HEIGHT = 10;
const WHITE: Rgb = [255, 255, 255];
/** Layer 0 of the block textures is plain white. */
const PLAIN_LAYER = 0;

/** Sampled columns of a tile plus a border, so neighbouring tiles agree along their edges. */
interface Grid {
  id: TileId;
  x0: number;
  z0: number;
  step: number;
  border: number;
  size: number;
  /** Surface as shown, below the layer if one is set. */
  tops: Int16Array;
  /** The world's true surface. */
  surface: Int16Array;
  /** All solid parts of each column, see SurfaceFinder. */
  runs?: number[][];
  biomes: Uint16Array;
  preliminary: (x: number, z: number) => number;
  /** What a Minecraft server generated. */
  engine?: EngineColumns;
  /** Surface block per column, -1 until computed. */
  blocks: Int16Array;
  /** Biomes in caves, by cubes of 4 blocks. */
  caveBiomes: Map<number, number>;
  /** Columns changed by landmarks: what was placed, and their top without that. */
  built?: Map<number, { spans: Span[]; natural: number }>;
}

/** Which way quads face. */
const [TOP, BOTTOM, WEST, EAST, NORTH, SOUTH] = [0, 1, 2, 3, 4, 5];

/** A growable list of quads. */
class QuadBuffer {
  /** Blocks per step of X and Z. */
  unit = 1;
  private places = new Int16Array(1 << 14);
  private sizes = new Uint16Array(1 << 13);
  private colors = new Uint8Array(1 << 14);
  private used = 0;
  private low = Infinity;
  private high = -Infinity;

  private add(face: number, x: number, y: number, z: number, width: number, height: number, color: Rgb, layer: number) {
    if (this.used === this.places.length) this.grow();
    const { places, sizes, colors, unit, used: at } = this;
    const isFlat = face <= BOTTOM;
    places[at] = x / unit;
    places[at + 1] = y;
    places[at + 2] = z / unit;
    places[at + 3] = width / unit;
    sizes[at / 2] = isFlat ? height / unit : height;
    sizes[at / 2 + 1] = layer;
    colors[at] = color[0];
    colors[at + 1] = color[1];
    colors[at + 2] = color[2];
    colors[at + 3] = face;
    this.used = at + 4;
    if (y < this.low) this.low = y;
    const top = isFlat ? y : y + height;
    if (top > this.high) this.high = top;
  }

  top(x0: number, z0: number, x1: number, z1: number, y: number, color: Rgb, layer: number) {
    this.add(TOP, x0, y, z0, x1 - x0, z1 - z0, color, layer);
  }

  bottom(x0: number, z0: number, x1: number, z1: number, y: number, color: Rgb, layer: number) {
    this.add(BOTTOM, x0, y, z0, x1 - x0, z1 - z0, color, layer);
  }

  west(x: number, z0: number, z1: number, y0: number, y1: number, color: Rgb, layer: number) {
    this.add(WEST, x, y0, z0, z1 - z0, y1 - y0, color, layer);
  }

  east(x: number, z0: number, z1: number, y0: number, y1: number, color: Rgb, layer: number) {
    this.add(EAST, x, y0, z0, z1 - z0, y1 - y0, color, layer);
  }

  north(z: number, x0: number, x1: number, y0: number, y1: number, color: Rgb, layer: number) {
    this.add(NORTH, x0, y0, z, x1 - x0, y1 - y0, color, layer);
  }

  south(z: number, x0: number, x1: number, y0: number, y1: number, color: Rgb, layer: number) {
    this.add(SOUTH, x0, y0, z, x1 - x0, y1 - y0, color, layer);
  }

  finish(): QuadData {
    return {
      places: this.places.slice(0, this.used),
      sizes: this.sizes.slice(0, this.used / 2),
      colors: this.colors.slice(0, this.used),
      low: this.low,
      high: this.high,
    };
  }

  reset(unit: number) {
    this.unit = unit;
    this.used = 0;
    this.low = Infinity;
    this.high = -Infinity;
  }

  private grow() {
    const length = this.places.length * 2;
    const copy = <T extends Int16Array | Uint8Array | Uint16Array>(next: T, old: T) => (next.set(old), next);
    this.places = copy(new Int16Array(length), this.places);
    this.sizes = copy(new Uint16Array(length / 2), this.sizes);
    this.colors = copy(new Uint8Array(length), this.colors);
  }
}

const scale = (color: Rgb, f: number): Rgb => [
  Math.min(255, color[0] * f), Math.min(255, color[1] * f), Math.min(255, color[2] * f),
];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];
const multiply = (a: Rgb, b: Rgb): Rgb => [(a[0] * b[0]) / 255, (a[1] * b[1]) / 255, (a[2] * b[2]) / 255];

/** Blocks that trees grow on. Blocks added by packs may be anything, so those are always accepted. */
const SOIL = /^minecraft:(.*(grass|dirt|podzol|mycelium|mud|moss|nylium|snow|farmland|soul_s).*)$|^(?!minecraft:)/;

/** Turns generated terrain into what the 3D view and the map draw. */
export class TileBuilder {
  private readonly world: World;
  // Not there if a Minecraft server generates the terrain.
  private readonly generator!: Generator;
  /** Generates distant terrain without caves, if the graphics card cannot do it with them. */
  private readonly simple!: Generator;
  private readonly rules!: SurfaceRules;
  private readonly biomeSampler!: BiomeSampler;
  private readonly planter: TreePlanter;
  private readonly pillars: ReturnType<typeof endPillars> | null;
  /** Index of the biome of basalt deltas, or -1. */
  private readonly delta: number;
  private readonly salt: number;
  private readonly hasTrees: boolean;
  private readonly theme: Theme;
  /** Colors by elevation, if the world is shown that way. */
  private readonly elevation: Rgb[] | null;
  private readonly elevationLinear: Rgb[] | null;
  private readonly lookByName: Map<string, BlockLook>;
  private readonly isSoil: boolean[];
  private readonly snow: number;
  private readonly ice: number;
  private readonly linearTints: Record<Tint, Rgb>[];
  private readonly quads = new QuadBuffer();
  private readonly caveQuads = new QuadBuffer();
  private readonly fluidQuads = new QuadBuffer();
  private readonly carver!: CaveCarver;
  /** Indexes of blocks by the numbers a Minecraft server gives them. */
  private readonly engineBlocks: number[] = [];

  constructor(world: World, seed: bigint) {
    const { config, biomes, blocks } = world;
    this.world = world;
    const ids = blocks.map(block => block.id);
    if (!config.engine) {
      // deepslate finds functions without caves odd, and says so dozens of times.
      const { warn } = console;
      console.warn = () => {};
      this.simple = createGenerator(withoutCaves(config), seed);
      console.warn = warn;
      // Last is the one whose functions stay registered.
      this.generator = createGenerator(config, seed);
      this.rules = new SurfaceRules(config, biomes, ids, this.generator.randomState);
      this.biomeSampler = new BiomeSampler(config.biomeSource, this.generator.randomState);
      this.carver = new CaveCarver(config, biomes, this.biomeSampler, seed);
    }
    this.planter = new TreePlanter(seed);
    this.pillars = config.id === 'minecraft:the_end' ? endPillars(seed) : null;
    this.delta = biomes.findIndex(biome => biome.id === DELTA_BIOME);
    this.salt = Number(BigInt.asUintN(20, seed));
    this.hasTrees = biomes.some(biome => biome.forest.kinds.length > 0);
    this.theme = themeFor(config);
    this.elevation = world.style === 'elevation' ? buildColorTable(this.theme, config.minY, config.height) : null;
    this.elevationLinear = this.elevation?.map(toLinear) ?? null;
    this.lookByName = new Map(blocks.map(block => [block.id, block]));
    this.isSoil = ids.map(id => SOIL.test(id));
    this.snow = ids.indexOf('minecraft:snow_block');
    this.ice = ids.indexOf('minecraft:ice');
    this.linearTints = biomes.map(biome => ({
      none: WHITE, grass: toLinear(biome.grass), foliage: toLinear(biome.foliage), water: toLinear(biome.water),
    }));
  }

  get engine() {
    return this.world.config.engine;
  }

  get dimension() {
    return this.world.config.id;
  }

  /** The height at which a dimension with a ceiling ends. */
  get roof(): number | null {
    const { hasCeiling, minY, height } = this.world.config;
    return hasCeiling ? minY + height : null;
  }

  /** What the graphics card can compute for a tile. */
  gpuRequests(id: TileId, kind: TileKind): GpuRequest[] {
    if (this.engine) return [];
    const border = this.borderOf(id.level, kind);
    const step = 1 << id.level;
    const size = N + border * 2;
    const x0 = id.tx * N * step - border * step;
    const z0 = id.tz * N * step - border * step;
    const w = this.generator.cellWidth;
    const columns: GpuRequest[] = step % w === 0 && this.isDistant({ ...id, layer: null }) ? [{ kind: 'columns', x0, z0, step, size }] : [];
    if (this.isDistant(id)) return columns;
    if (step % w === 0) return [{ kind: 'corners', x0, z0, step, size }, ...columns];
    const cells = (from: number) => Math.floor((from + (size - 1) * step) / w) - Math.floor(from / w) + 1;
    if (cells(x0) !== cells(z0)) return [];
    const corners: GpuRequest = { kind: 'corners', x0: Math.floor(x0 / w) * w, z0: Math.floor(z0 / w) * w, step: w, size: cells(x0) + 1 };
    return [{ kind: 'blocks', x0, z0, step, size, instead: corners }];
  }

  /** Canopies on maps reach over tile edges, so trees just outside matter too. */
  private borderOf(level: number, kind: TileKind): number {
    return kind === 'map' && level <= MAX_TREE_LEVEL ? 2 * TREE_CELL : 1;
  }

  /** Whether a tile only knows the surface, and nothing below it. */
  private isDistant({ level, layer }: TileId): boolean {
    return level > MAX_CAVE_LEVEL && layer === null && this.theme.fluid !== null && !this.world.config.hasCeiling;
  }

  /** Without `caves`, a tile only shows what can be seen from above. */
  mesh(id: TileId & { caves?: boolean }, engine?: EngineColumns, gpu?: GpuData): MeshTile {
    const grid = engine ? this.adopt(id, engine) : this.sample(id, 1, true, gpu, id.caves !== false);
    this.addLandmarks(grid);
    const { step, size, tops, biomes } = grid;
    const { config, blocks } = this.world;
    const canopy = id.level > MAX_TREE_LEVEL ? this.canopy(grid) : null;
    const { quads, caveQuads, fluidQuads, elevationLinear } = this;
    // Trees are made of single blocks; farther out, numbers would get too large.
    const unit = id.level <= MAX_TREE_LEVEL ? 1 : step;
    for (const buffer of [quads, caveQuads, fluidQuads]) buffer.reset(unit);

    // Runs as drawn, including canopy.
    const runs = grid.runs!;
    if (canopy) runs.forEach((run, at) => { if (canopy[at]) run[0] += CANOPY_HEIGHT; });
    const topOf = (at: number): number => (runs[at].length > 0 ? runs[at][0] : VOID);
    const hasVoid = !this.theme.fluid;
    const hasHiddenCaves = !hasVoid && !config.hasCeiling;
    /** Where a face goes that looks into the air of column `at` at height `y`. */
    const bufferFor = (at: number, y: number) => (hasHiddenCaves && y < topOf(at) - CAVE_DEPTH ? caveQuads : quads);

    const topLook = (at: number): BlockLook => {
      const kind = canopy?.[at];
      return (kind && this.lookByName.get(kind.leaves)) || blocks[this.coverBlock(grid, at)];
    };
    const tint = (look: BlockLook, at: number, y = tops[at]): Rgb =>
      elevationLinear
        ? elevationLinear[Math.max(0, Math.min(elevationLinear.length - 1, y - config.minY))]
        : look.flat ?? this.linearTints[biomes[at]][look.tint];
    const layerOf = (layer: number) => (elevationLinear ? PLAIN_LAYER : layer);
    const lava = hasHiddenCaves && !this.engine?.isSaved ? this.lookByName.get('minecraft:lava') : undefined;
    const lavaY = config.minY + CAVE_LAVA_HEIGHT;
    // Exposed ground further down than this repeats the last block; far away it would not be seen anyway.
    const detailDepth = step === 1 ? 64 : step <= 4 ? 10 : 3;
    const stack: number[] = [];
    type Emit = (buffer: QuadBuffer, y0: number, y1: number, color: Rgb, layer: number) => void;

    /** Part of the side of a column's topmost run, showing the layers of the ground. */
    const surfaceSide = (at: number, air: number, low: number, high: number, cover: BlockLook, emit: Emit) => {
      const buffer = bufferFor(air, high - 1);
      if (elevationLinear) {
        emit(buffer, low, high, tint(cover, at), PLAIN_LAYER);
        return;
      }
      const top = topOf(at);
      const lookAt = (depth: number): BlockLook => {
        const ground = canopy?.[at] ? depth - CANOPY_HEIGHT : depth;
        if (depth === 0 || ground < 0) return cover;
        return blocks[(stack[ground] ??= this.blockBelow(grid, at, ground))];
      };
      let end = high;
      let current = lookAt(Math.min(detailDepth, top - high));
      for (let depth = top - high + 1; depth <= detailDepth && top - depth > low; depth += 1) {
        const below = lookAt(depth);
        if (below === current) continue;
        emit(buffer, top - depth, end, tint(current, at), current.side);
        current = below;
        end = top - depth;
      }
      emit(buffer, low, end, tint(current, at), current.side);
    };
    const caveSide = (at: number, air: number, runTop: number, low: number, high: number, emit: Emit) => {
      for (let end = high; end > low;) {
        const start = Math.max(low, Math.floor((end - 1) / 8) * 8);
        const look = blocks[this.caveBlock(grid, at, end - 1, runTop - end + 1)];
        emit(bufferFor(air, end - 1), start, end, tint(look, at, end), layerOf(look.side));
        end = start;
      }
    };

    for (let j = 0; j < N; j += 1) {
      const z0 = j * step;
      const z1 = z0 + step;
      let runStart = 0;
      let fluidStart = 0;
      for (let i = 0; i < N; i += 1) {
        const at = (j + 1) * size + i + 1;
        const y = topOf(at);
        const next = at + 1;
        const x0 = i * step;
        const x1 = x0 + step;

        const fluid = this.fluidAt(grid, at);
        if (!(i + 1 < N && this.sameFluid(fluid, this.fluidAt(grid, next)) && (fluid?.look.tint !== 'water' || biomes[at] === biomes[next]))) {
          if (fluid) {
            fluidQuads.top(fluidStart * step, z0, x1, z1, fluid.y, fluid.look.flat ?? this.linearTints[biomes[at]][fluid.look.tint], fluid.look.top);
          }
          fluidStart = i + 1;
        }

        if (y === VOID) {
          runStart = i + 1;
          continue;
        }
        const look = topLook(at);
        const color = tint(look, at);
        const joins = i + 1 < N && topOf(next) === y && topLook(next) === look
          && (look.tint === 'none' || elevationLinear !== null || biomes[next] === biomes[at]);
        if (!joins) {
          quads.top(runStart * step, z0, x1, z1, y, color, layerOf(look.top));
          runStart = i + 1;
        }

        stack.length = 0;
        const run = runs[at];
        const face = (neighbour: number, isTileEdge: boolean, emit: Emit) => {
          const other = runs[neighbour];
          for (let k = 0; k < run.length; k += 2) {
            const bottom = run[k + 1];
            const side = (low: number, high: number) => {
              if (k === 0) surfaceSide(at, neighbour, low, high, look, emit);
              else caveSide(at, neighbour, run[k], low, high, emit);
            };
            // Whatever the neighbour does not cover is exposed.
            let high = run[k];
            for (let o = 0; o < other.length && high > bottom; o += 2) {
              if (other[o + 1] >= high) continue;
              if (other[o] <= bottom) break;
              if (other[o] < high) side(other[o], high);
              high = other[o + 1];
            }
            if (high > bottom) side(bottom, high);
            // Tiles of different detail do not line up, so edges reach below the neighbour to close the gap.
            if (k === 0 && isTileEdge && other.length > 0) {
              const gapTop = Math.min(run[0], other[0]);
              const gapBottom = Math.max(bottom, gapTop - step * 3);
              if (gapBottom < gapTop) side(gapBottom, gapTop);
            }
          }
        };
        face(at - 1, i === 0, (buffer, a, b, c, l) => buffer.west(x0, z0, z1, a, b, c, l));
        face(at + 1, i === N - 1, (buffer, a, b, c, l) => buffer.east(x1, z0, z1, a, b, c, l));
        face(at - size, j === 0, (buffer, a, b, c, l) => buffer.north(z0, x0, x1, a, b, c, l));
        face(at + size, j === N - 1, (buffer, a, b, c, l) => buffer.south(z1, x0, x1, a, b, c, l));

        // Undersides, and the floors of caves.
        for (let k = 0; k < run.length; k += 2) {
          const bottom = run[k + 1];
          if (bottom > config.minY || hasVoid) {
            const ceiling = blocks[this.caveBlock(grid, at, bottom, run[k] - bottom)];
            bufferFor(at, bottom - 1).bottom(x0, z0, x1, z1, bottom, tint(ceiling, at, bottom), layerOf(ceiling.bottom));
          }
          if (k === 0) continue;
          const floor = blocks[this.caveBlock(grid, at, run[k] - 1, 1)];
          bufferFor(at, run[k]).top(x0, z0, x1, z1, run[k], tint(floor, at, run[k]), layerOf(floor.top));
          if (lava && run[k] < lavaY && run[k - 1] > lavaY) {
            caveQuads.top(x0, z0, x1, z1, lavaY, WHITE, layerOf(lava.top));
          }
        }
      }
    }

    if (id.level <= MAX_TREE_LEVEL) {
      for (const tree of this.trees(grid)) this.addTree(tree, grid);
    }
    return { unit, solid: quads.finish(), caves: caveQuads.finish(), fluid: fluidQuads.finish(), ...this.ownColumns(grid), ...(id.level === 0 && this.ownRuns(grid)) };
  }

  map(id: TileId, engine?: EngineColumns, gpu?: GpuData): MapTile {
    const border = engine ? 1 : this.borderOf(id.level, 'map');
    const grid = engine ? this.adopt(id, engine) : this.sample(id, border, false, gpu);
    this.addLandmarks(grid);
    const { step, size, tops, biomes } = grid;
    const { config, blocks } = this.world;
    const canopy = id.level > MAX_TREE_LEVEL ? this.canopy(grid) : null;
    const pixels = new Uint8ClampedArray(N * N * 4);
    const put = (i: number, j: number, [r, g, b]: Rgb) => {
      const at = (j * N + i) * 4;
      pixels[at] = r;
      pixels[at + 1] = g;
      pixels[at + 2] = b;
      pixels[at + 3] = 255;
    };
    const tinted = (look: BlockLook, biome: number): Rgb =>
      look.tint === 'none' ? look.color : multiply(look.color, this.world.biomes[biome][look.tint]);

    for (let j = 0; j < N; j += 1) {
      for (let i = 0; i < N; i += 1) {
        const at = (j + border) * size + i + border;
        const y = tops[at];
        if (y === VOID) continue;
        // Like Minecraft's maps: slopes facing north-west are lit, the others shaded.
        const reference = (v: number) => (v === VOID ? y : v);
        const rise = (2 * y - reference(tops[at - size]) - reference(tops[at - 1])) / step;
        const light = 1 + Math.max(-0.3, Math.min(0.22, rise * 0.11));
        const kind = canopy?.[at];
        const look = (kind && this.lookByName.get(kind.leaves)) || blocks[this.coverBlock(grid, at)];
        const base = this.elevation ? this.elevation[y - config.minY] : tinted(look, biomes[at]);
        let color = scale(base, light);
        const fluid = this.fluidAt(grid, at);
        if (fluid) {
          const fluidColor = tinted(fluid.look, biomes[at]);
          color = fluid.look.tint === 'none'
            ? fluidColor
            : mix(color, fluidColor, Math.min(0.85, 0.55 + (fluid.y - y) * 0.015));
        }
        const grain = 0.95 + hash(grid.x0 / step + i, grid.z0 / step + j, 7) * 0.1;
        put(i, j, scale(color, grain));
      }
    }

    if (id.level <= MAX_TREE_LEVEL) {
      for (const tree of this.trees(grid)) {
        const look = this.lookByName.get(tree.kind.leaves);
        if (!look) continue;
        const leaves = tinted(look, biomes[this.columnAt(grid, tree.x, tree.z)]);
        const reach = Math.min(3, tree.kind.radius) + 0.5;
        const centre = (tree.kind.trunkWidth - 1) / 2 + 0.5;
        for (let dz = -4; dz <= 5; dz += 1) {
          for (let dx = -4; dx <= 5; dx += 1) {
            const distance = Math.hypot(dx + 0.5 - centre, dz + 0.5 - centre);
            if (distance > reach) continue;
            const i = Math.floor((tree.x + dx - grid.x0) / step);
            const j = Math.floor((tree.z + dz - grid.z0) / step);
            if (i < 0 || j < 0 || i >= N || j >= N) continue;
            const light = 1.12 - 0.08 * distance - 0.03 * (dx + dz) + hash(tree.x + dx, tree.z + dz, 11) * 0.12;
            put(i, j, scale(leaves, light));
          }
        }
      }
    }
    return { pixels, ...this.ownColumns(grid) };
  }

  // ---- terrain ----------------------------------------------------------------------------------------------------

  private sample(id: TileId, border: number, withRuns = false, gpu: GpuData = {}, hasCaves = true): Grid {
    const { level, tx, tz, layer } = id;
    const { config } = this.world;
    const step = 1 << level;
    const x0 = tx * N * step;
    const z0 = tz * N * step;
    const size = N + border * 2;
    const isOpen = !this.theme.fluid || config.hasCeiling;
    const isDistant = this.isDistant(id);
    const { surface: finder } = isDistant && gpu.isUnavailable ? this.simple : this.generator;
    const at = [x0 - border * step, z0 - border * step, step, size] as const;

    const carved = level <= MAX_CARVED_LEVEL ? this.carver.carve(...at) : null;
    const biomes = new Uint16Array(size * size);
    const known = new Map<number, number>();
    const setBiome = (index: number, x: number, z: number, top: number, find: (y: number) => number) => {
      // Under water, what counts is what the water looks like.
      const isFlooded = (layer === null || columns) && config.fluid === 'water' && top < config.seaLevel;
      const y = isFlooded ? config.seaLevel : top;
      // Biomes come in cubes of 4 blocks.
      const key = ((x >> 2) - (at[0] >> 2)) * 2 ** 17 + (z >> 2) - (at[1] >> 2) + (y >> 2) * 2 ** 34;
      let biome = known.get(key);
      if (biome === undefined) known.set(key, (biome = find(y)));
      biomes[index] = biome;
    };
    // The terrain already knows most of the climate.
    const isShared = this.biomeSampler.usesClimate && this.generator.cellWidth === 4;
    const climate = (index: number, y: number) => finder.climate(index, y);
    const { columns } = gpu;
    const onColumn = isShared && !columns
      ? (index: number, x: number, z: number, top: number) =>
        setBiome(index, x, z, top, y => this.biomeSampler.find(y, climate))
      : null;

    const corners = gpu.corners ? { values: gpu.corners } : null;
    const blocks = gpu.blocks ? new BlockBits(size, config.height, new Uint32Array(gpu.blocks.buffer)) : null;
    let tops: Int16Array;
    let runs: number[][] | undefined;
    const fromAfar = () => {
      if (!columns) return finder.sample(...at, { onColumn });
      const heights = Int16Array.from({ length: size * size }, (_, index) => columns[index * COLUMN_VALUES]);
      if (isShared) {
        for (let index = 0; index < size * size; index += 1) {
          const x = at[0] + (index % size) * step;
          const z = at[1] + Math.floor(index / size) * step;
          setBiome(index, x, z, heights[index], y => this.biomeSampler.find(y, i => columns[index * COLUMN_VALUES + 1 + i]));
        }
      }
      return heights;
    };
    if (withRuns && isDistant) {
      tops = fromAfar();
      runs = Array.from(tops, top => (top === VOID ? [] : [top, config.minY]));
    } else if (withRuns && layer === null && !isOpen && (level > 0 || !hasCaves)) {
      tops = finder.sample(...at, { carved, onColumn, corners, blocks });
      runs = Array.from(tops, top => (top === VOID ? [] : [top, config.minY]));
    } else if (withRuns) {
      // Caves matter nearby, overhangs everywhere; worlds without bottom or with a roof are all overhangs.
      const maxDepth = isOpen || level === 0 ? Infinity : level === 1 ? 64 : level === 2 ? 32 : 16;
      ({ tops, runs } = finder.sampleRuns(...at, { layer, carved, onColumn, corners, blocks, stepY: step, maxDepth }));
    } else if (isDistant) tops = fromAfar();
    else tops = finder.sample(...at, { layer, carved, onColumn, corners, blocks });
    let surface = tops;
    if (layer !== null) {
      // Under a roof, everything counts as underground.
      surface = config.hasCeiling ? new Int16Array(size * size).fill(config.minY + config.height)
        : columns ? fromAfar() : finder.sample(...at, { carved, corners, blocks });
    }

    if (!isShared) {
      for (let index = 0; index < size * size; index += 1) {
        const x = at[0] + (index % size) * step;
        const z = at[1] + Math.floor(index / size) * step;
        setBiome(index, x, z, tops[index], y => this.biomeSampler.at(x, y, z));
      }
    }
    return {
      id, x0, z0, step, border, size, tops, surface, runs, biomes,
      preliminary: this.samplePreliminary(at[0], at[1], step, size),
      blocks: new Int16Array(size * size).fill(-1),
      caveBiomes: new Map(),
    };
  }

  /** Makes a grid of what a Minecraft server generated. */
  private adopt(id: TileId, engine: EngineColumns): Grid {
    const step = 1 << id.level;
    const size = ENGINE_COLUMNS;
    const tops = Int16Array.from(engine.runs, run => (run.length > 0 ? run[0] : VOID));
    const last = this.world.biomes.length - 1;
    for (const [index, { id: block, color }] of engine.palette) this.engineBlocks[index] ??= this.knownBlock(block, color);
    return {
      id, step, size, tops, x0: id.tx * N * step, z0: id.tz * N * step, border: 1, engine,
      surface: tops,
      runs: engine.runs,
      biomes: engine.biomes.map(biome => Math.min(biome, last)),
      preliminary: () => 0,
      blocks: new Int16Array(size * size).fill(-1),
      caveBiomes: new Map(),
    };
  }

  /** Index of a block. Ones without textures get the color they have on Minecraft's maps. */
  private knownBlock(id: string, color: number): number {
    const { blocks } = this.world;
    let look = this.lookByName.get(id);
    if (!look) {
      const rgb: Rgb = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
      look = { id, top: PLAIN_LAYER, side: PLAIN_LAYER, bottom: PLAIN_LAYER, tint: 'none', color: rgb, flat: toLinear(rgb) };
      this.lookByName.set(id, look);
      this.isSoil.push(SOIL.test(id));
      blocks.push(look);
    }
    return blocks.indexOf(look);
  }

  /** Minecraft's estimate of the surface, which it takes at chunk corners and interpolates. */
  private samplePreliminary(fromX: number, fromZ: number, step: number, size: number) {
    const spacing = Math.max(16, step * 4);
    const x0 = Math.floor(fromX / spacing);
    const z0 = Math.floor(fromZ / spacing);
    const count = Math.floor(((size - 1) * step) / spacing) + 3;
    const { preliminary: finder, cellHeight } = this.generator;
    const heights = finder.sample(x0 * spacing, z0 * spacing, spacing, count);
    const value = (i: number, j: number) => {
      const height = heights[j * count + i];
      return height === VOID ? this.world.config.minY : Math.floor((height - 1) / cellHeight) * cellHeight;
    };
    return (x: number, z: number): number => {
      const fx = x / spacing - x0;
      const fz = z / spacing - z0;
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      const north = value(i, j) + (fx - i) * (value(i + 1, j) - value(i, j));
      const south = value(i, j + 1) + (fx - i) * (value(i + 1, j + 1) - value(i, j + 1));
      return Math.floor(north + (fz - j) * (south - north));
    };
  }

  private ownColumns({ border, size, tops, biomes }: Grid) {
    const heights = new Int16Array(N * N);
    const ownBiomes = new Uint16Array(N * N);
    for (let j = 0; j < N; j += 1) {
      const start = (j + border) * size + border;
      heights.set(tops.subarray(start, start + N), j * N);
      ownBiomes.set(biomes.subarray(start, start + N), j * N);
    }
    return { heights, biomes: ownBiomes };
  }

  private ownRuns({ size, runs }: Grid) {
    const starts = new Uint16Array(N * N + 1);
    const list: number[] = [];
    for (let at = 0; at < N * N; at += 1) {
      list.push(...runs![(Math.floor(at / N) + 1) * size + (at % N) + 1]);
      starts[at + 1] = list.length;
    }
    return { starts, runs: Int16Array.from(list) };
  }

  /** Whether a column shows the true surface, rather than a cut or a cave. */
  private isSurface({ tops, surface, id }: Grid, at: number): boolean {
    // Distant tiles round heights.
    return Math.abs(tops[at] - surface[at]) < (1 << id.level) && (id.layer === null || !this.world.config.hasCeiling);
  }

  // ---- landmarks --------------------------------------------------------------------------------------------------

  /** The block placed at a height, if there is one. */
  private placedBlock(spans: Span[], y: number): number | undefined {
    for (let i = spans.length - 1; i >= 0; i -= 1) {
      const { from, to, block } = spans[i];
      if (y >= from && y < to && block !== null) return this.indexOf(block);
    }
    return undefined;
  }

  private indexOf(block: string): number {
    const look = this.lookByName.get(block);
    return look ? this.world.blocks.indexOf(look) : 0;
  }

  private addLandmarks(grid: Grid) {
    if (this.engine?.isSaved) return;
    if (this.pillars) this.addEndLandmarks(grid, this.pillars);
    if (this.delta >= 0 && grid.biomes.includes(this.delta)) this.addDelta(grid);
  }

  private addEndLandmarks(grid: Grid, pillars: ReturnType<typeof endPillars>) {
    const { x0, z0, step, border, size, tops } = grid;
    if (step > 16) return;
    const middle = step <= 4 ? this.columnAt(grid, 0, 0) : -1;
    const centre = middle >= 0 && tops[middle] !== VOID ? tops[middle] : null;
    for (let at = 0; at < size * size; at += 1) {
      const x = x0 + ((at % size) - border) * step;
      const z = z0 + (Math.floor(at / size) - border) * step;
      if (Math.abs(x) > END_REACH || Math.abs(z) > END_REACH) continue;
      const spans = endSpans(pillars, this.world.config.minY, x, z, step, centre);
      if (spans.length > 0) this.place(grid, at, spans);
    }
  }

  private addDelta(grid: Grid) {
    const { x0, z0, step, border, size, tops, biomes } = grid;
    const { seaLevel } = this.world.config;
    const [basalt, magma, lava] = ['basalt', 'magma_block', 'lava'].map(name => this.indexOf(`minecraft:${name}`));
    const isFloor = (at: number) => biomes[at] === this.delta && tops[at] !== VOID && this.isFloor(grid, at);
    if (grid.id.level > MAX_TREE_LEVEL) {
      // Single pools cannot be told apart any more.
      for (let at = 0; at < size * size; at += 1) {
        if (!isFloor(at) || tops[at] <= seaLevel) continue;
        const roll = hash(x0 / step + (at % size), z0 / step + Math.floor(at / size), this.salt);
        if (roll < 0.45) grid.blocks[at] = roll < 0.3 ? lava : roll < 0.4 ? magma : basalt;
      }
      return;
    }
    const { pools, raised } = deltaFeatures({
      x0: x0 - border * step,
      z0: z0 - border * step,
      step,
      size,
      isDelta: isFloor,
      isClear: at => {
        const top = tops[at];
        return isFloor(at) && top > seaLevel && [at - 1, at + 1, at - size, at + size].every(side => !(tops[side] < top));
      },
    }, this.salt);
    for (let at = 0; at < size * size; at += 1) {
      if (pools[at] > 0) grid.blocks[at] = pools[at] === 1 ? magma : lava;
      if (raised[at] === 0) continue;
      grid.blocks[at] = -1;
      this.place(grid, at, [{ from: tops[at], to: Math.max(tops[at], seaLevel) + raised[at], block: 'minecraft:basalt' }]);
    }
  }

  /** Whether a column is cut neither by the layer nor by the roof. */
  private isFloor({ tops, id }: Grid, at: number): boolean {
    const { minY, height } = this.world.config;
    return tops[at] < minY + height && (id.layer === null || tops[at] <= id.layer);
  }

  /** Changes a column. */
  private place(grid: Grid, at: number, spans: Span[]) {
    const { tops, surface, runs, engine, id } = grid;
    const limit = id.layer === null ? Infinity : id.layer + 1;
    (grid.built ??= new Map()).set(at, { spans, natural: tops[at] });
    const old = runs?.[at];
    let column = old ?? (tops[at] === VOID ? [] : [tops[at], this.world.config.minY]);
    for (const { from, to, block } of spans) {
      if (from < limit) column = editRuns(column, from, Math.min(to, limit), block !== null);
    }
    tops[at] = column.length > 0 ? column[0] : VOID;
    if (surface !== tops) surface[at] = tops[at];
    if (runs) runs[at] = column;
    if (!engine || !old) return;
    const strata = engine.strata[at];
    engine.strata[at] = Array.from({ length: column.length / 2 }, (_, k) => {
      const source = strata.findIndex((__, n) => old[n * 2] > column[k * 2 + 1] && old[n * 2 + 1] < column[k * 2]);
      return source < 0
        ? { blocks: strata[0]?.blocks ?? [...engine.palette.keys()].slice(0, 1), depths: [0], cut: 0 }
        : { ...strata[source], cut: strata[source].cut + old[source * 2] - column[k * 2] };
    });
  }

  /** Index of the block `below` blocks under the top of a column. */
  private blockBelow(grid: Grid, at: number, below: number): number {
    const { x0, z0, step, border, size, tops, surface, biomes, id } = grid;
    const built = grid.built?.get(at);
    const placed = built && this.placedBlock(built.spans, tops[at] - 1 - below);
    if (placed !== undefined) return placed;
    const raise = built && built.natural !== VOID ? Math.max(0, tops[at] - built.natural) : 0;
    if (grid.engine) return this.engineBlocks[blockAt(grid.engine.strata[at][0], below)];
    const { config } = this.world;
    const { position } = this.rules;
    const i = at % size;
    const j = Math.floor(at / size);
    const y = tops[at] - 1;
    const isSurface = this.isSurface(grid, at);
    const isCut = !isSurface && tops[at] - 1 === id.layer;
    position.x = x0 + (i - border) * step;
    position.z = z0 + (j - border) * step;
    position.y = y - below;
    position.biome = biomes[at];
    position.depth = (isCut ? surface[at] - y : 1) + below - raise;
    position.waterY = isSurface && config.fluid !== 'none' && surface[at] < config.seaLevel ? config.seaLevel : -Infinity;
    position.preliminaryY = grid.preliminary(position.x, position.z);
    const west = surface[j * size + Math.max(0, i - 1)];
    const east = surface[j * size + Math.min(size - 1, i + 1)];
    const north = surface[Math.max(0, j - 1) * size + i];
    const south = surface[Math.min(size - 1, j + 1) * size + i];
    position.steep = south >= north + 4 * step || west >= east + 4 * step;
    return this.rules.evaluate();
  }

  /** Index of the block at a height inside a cave, `depth` blocks below the air above. */
  private caveBlock(grid: Grid, at: number, y: number, depth: number): number {
    const { x0, z0, step, border, size } = grid;
    const built = grid.built?.get(at);
    const placed = built && this.placedBlock(built.spans, y);
    if (placed !== undefined) return placed;
    if (grid.engine) {
      const runs = grid.engine.runs[at];
      let run = 0;
      while (run * 2 + 2 < runs.length && y < runs[run * 2 + 1]) run += 1;
      return this.engineBlocks[blockAt(grid.engine.strata[at][run], depth)];
    }
    const { position } = this.rules;
    const x = x0 + ((at % size) - border) * step;
    position.x = x;
    position.y = y;
    position.z = z0 + (Math.floor(at / size) - border) * step;
    const { z } = position;
    const cube = ((z >> 2) - (z0 >> 2) + 4096) * 2 ** 34 + ((position.x >> 2) - (x0 >> 2) + 4096) * 2 ** 17 + ((y - this.world.config.minY) >> 2);
    // From afar, biomes of caves do not matter.
    position.biome = step > 2 ? grid.biomes[at] : grid.caveBiomes.get(cube) ?? UNKNOWN_BIOME;
    this.rules.findBiome = () => {
      const biome = this.biomeSampler.at(x, y, z);
      grid.caveBiomes.set(cube, biome);
      return biome;
    };
    position.depth = depth;
    position.waterY = -Infinity;
    position.preliminaryY = grid.preliminary(position.x, position.z);
    position.steep = false;
    return this.rules.evaluate();
  }

  private topBlock(grid: Grid, at: number): number {
    if (grid.blocks[at] < 0) grid.blocks[at] = this.blockBelow(grid, at, 0);
    return grid.blocks[at];
  }

  /** The block seen from above, which may be snow lying on the surface. */
  private coverBlock(grid: Grid, at: number): number {
    const { tops, biomes } = grid;
    const isSnowy = this.snow >= 0 && !this.engine?.isSaved && this.isSurface(grid, at)
      && tops[at] >= (this.theme.fluid?.y ?? -Infinity) && isFrozen(this.world.biomes[biomes[at]], tops[at]);
    return isSnowy ? this.snow : this.topBlock(grid, at);
  }

  private readonly fluidCache = new Map<string, { y: number; look: BlockLook }>();

  /** The fluid or ice covering a column. */
  private fluidAt(grid: Grid, at: number): { y: number; look: BlockLook } | null {
    const { tops, id, biomes } = grid;
    const { config, blocks } = this.world;
    const top = tops[at];
    const limit = id.layer === null ? Infinity : id.layer + 1;
    let y: number;
    let name: string;
    if (grid.engine) {
      const { fluidY, fluidBlock } = grid.engine;
      if (fluidY[at] === VOID || top === VOID) return null;
      y = Math.min(fluidY[at], limit);
      name = blocks[this.engineBlocks[fluidBlock[at]]].id;
      if (name === 'minecraft:water' && !this.engine!.isSaved && y === config.seaLevel && this.ice >= 0 && isFrozen(this.world.biomes[biomes[at]], y)) name = blocks[this.ice].id;
    } else if (top === VOID || config.fluid === 'none') return null;
    else if (config.fluid === 'lava') {
      y = Math.min(config.seaLevel, limit);
      name = 'minecraft:lava';
    } else if (this.isSurface(grid, at)) {
      y = Math.min(config.seaLevel, limit);
      const isIcy = y === config.seaLevel && this.ice >= 0 && isFrozen(this.world.biomes[biomes[at]], y);
      name = isIcy ? blocks[this.ice].id : 'minecraft:water';
    } else {
      y = Math.min(config.minY + CAVE_LAVA_HEIGHT, limit);
      name = 'minecraft:lava';
    }
    if (top >= y) return null;
    const key = `${name} ${y}`;
    let fluid = this.fluidCache.get(key);
    const look = this.lookByName.get(name);
    if (!fluid && look) this.fluidCache.set(key, (fluid = { y, look }));
    return fluid ?? null;
  }

  private sameFluid(a: { y: number; look: BlockLook } | null, b: typeof a): boolean {
    return a === b;
  }

  private columnAt({ x0, z0, step, border, size }: Grid, x: number, z: number): number {
    const i = Math.floor((x - x0) / step) + border;
    const j = Math.floor((z - z0) / step) + border;
    return i < 0 || j < 0 || i >= size || j >= size ? -1 : j * size + i;
  }

  // ---- trees ------------------------------------------------------------------------------------------------------

  /** Whether a tree can stand on a column. */
  private isPlantable(grid: Grid, at: number): boolean {
    if (at < 0) return false;
    const { config } = this.world;
    const top = grid.tops[at];
    return top !== VOID && top >= (this.theme.fluid?.y ?? -Infinity) && top < config.minY + config.height
      && this.isSurface(grid, at) && this.isSoil[this.topBlock(grid, at)];
  }

  /** Trees standing in the grid, including its border if that is wide enough. */
  private trees(grid: Grid): Tree[] {
    if (!this.hasTrees) return [];
    const { id, step, border, biomes } = grid;
    const cells = (N * step) / TREE_CELL;
    const margin = Math.floor((border * step) / TREE_CELL);
    const trees: Tree[] = [];
    for (let j = -margin; j < cells + margin; j += 1) {
      for (let i = -margin; i < cells + margin; i += 1) {
        const spot = this.planter.spot(id.tx * cells + i, id.tz * cells + j);
        const at = this.columnAt(grid, spot.x, spot.z);
        if (at < 0) continue;
        const tree = this.planter.treeFor(this.world.biomes[biomes[at]].forest, spot);
        if (tree && this.isPlantable(grid, at)) trees.push(tree);
      }
    }
    return trees;
  }

  /** For distant tiles: the trees covering each column. */
  private canopy(grid: Grid): (TreeKind | null)[] | null {
    if (!this.hasTrees) return null;
    const { x0, z0, step, border, size, biomes } = grid;
    return Array.from({ length: size * size }, (_, at) => {
      const x = x0 + ((at % size) - border) * step;
      const z = z0 + (Math.floor(at / size) - border) * step;
      const kind = this.planter.canopyAt(this.world.biomes[biomes[at]].forest, x, z);
      return kind && this.isPlantable(grid, at) ? kind : null;
    });
  }

  private addTree(tree: Tree, grid: Grid) {
    const { quads } = this;
    const at = this.columnAt(grid, tree.x, tree.z);
    const x = tree.x - grid.x0;
    const y = grid.tops[at];
    const z = tree.z - grid.z0;
    const { layer } = grid.id;
    for (const { box: [x0, y0, z0, x1, rawY1, z1], block } of treeBoxes(tree)) {
      const look = this.lookByName.get(block);
      const y1 = layer === null ? rawY1 : Math.min(rawY1, layer + 1 - y);
      if (!look || y1 <= y0) continue;
      const color = this.linearTints[grid.biomes[at]][look.tint];
      quads.top(x + x0, z + z0, x + x1, z + z1, y + y1, color, look.top);
      quads.west(x + x0, z + z0, z + z1, y + y0, y + y1, color, look.side);
      quads.east(x + x1, z + z0, z + z1, y + y0, y + y1, color, look.side);
      quads.north(z + z0, x + x0, x + x1, y + y0, y + y1, color, look.side);
      quads.south(z + z1, x + x0, x + x1, y + y0, y + y1, color, look.side);
      if (y0 > 0) quads.bottom(x + x0, z + z0, x + x1, z + z1, y + y0, color, look.bottom);
    }
  }
}
