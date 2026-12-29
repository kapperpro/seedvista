/** Digs the caves and ravines that Minecraft carves out of finished terrain. */
import { BlockBits } from './BlockBits.ts';
import type { BiomeSampler } from './biomes.ts';
import { JavaRandom } from './javaRandom.ts';
import {
  asObject, withNamespace, withoutNamespace, type Biome, type DimensionConfig, type Json, type JsonObject,
} from './types.ts';

/** How far from its chunk a carver can reach, in chunks. */
const RANGE = 8;
const MAX_LENGTH = (4 * 2 - 1) * 16;

/** Decides which blocks stay; gets offsets from the centre, scaled to a unit sphere, and Y. */
type Skip = (dx: number, dy: number, dz: number, y: number) => boolean;

/** Which blocks of a square of columns, `step` blocks apart, were carved out. */
export class CarvedArea {
  private readonly x0: number;
  private readonly z0: number;
  private readonly step: number;
  /** Columns per side. */
  private readonly size: number;
  private readonly minY: number;
  private readonly height: number;
  readonly bits: BlockBits;

  constructor(x0: number, z0: number, step: number, size: number, minY: number, height: number) {
    this.x0 = x0;
    this.z0 = z0;
    this.step = step;
    this.size = size;
    this.minY = minY;
    this.height = height;
    this.bits = new BlockBits(size, height);
  }

  has(x: number, y: number, z: number): boolean {
    const i = (x - this.x0) / this.step;
    const j = (z - this.z0) / this.step;
    const k = y - this.minY;
    if (i < 0 || j < 0 || k < 0 || i >= this.size || j >= this.size || k >= this.height) return false;
    return ((this.bits.words[this.bits.start(i, j) + (k >> 5)] >> (k & 31)) & 1) === 1;
  }

  dig(x: number, y: number, z: number, radius: number, radiusY: number, skip: Skip) {
    const { x0, z0, step, size, minY, height, bits } = this;
    const { words } = bits;
    const fromI = Math.max(0, Math.ceil((Math.floor(x - radius) - 1 - x0) / step));
    const toI = Math.min(size - 1, Math.floor((Math.floor(x + radius) - x0) / step));
    const fromJ = Math.max(0, Math.ceil((Math.floor(z - radius) - 1 - z0) / step));
    const toJ = Math.min(size - 1, Math.floor((Math.floor(z + radius) - z0) / step));
    if (fromI > toI || fromJ > toJ) return;
    const fromY = Math.max(Math.floor(y - radiusY) - 1, minY + 1);
    const toY = Math.min(Math.floor(y + radiusY) + 1, minY + height - 8);
    for (let i = fromI; i <= toI; i += 1) {
      const dx = (x0 + i * step + 0.5 - x) / radius;
      for (let j = fromJ; j <= toJ; j += 1) {
        const dz = (z0 + j * step + 0.5 - z) / radius;
        if (dx * dx + dz * dz >= 1) continue;
        const column = bits.start(i, j);
        for (let by = toY; by > fromY; by -= 1) {
          if (skip(dx, (by - 0.5 - y) / radiusY, dz, by)) continue;
          const k = by - minY;
          words[column + (k >> 5)] |= 1 << (k & 31);
        }
      }
    }
  }

  /** Whether something reaching `reach` blocks from a position could touch the area. */
  isNear(x: number, z: number, reach: number): boolean {
    const width = this.size * this.step;
    return x + reach >= this.x0 && x - reach <= this.x0 + width
      && z + reach >= this.z0 && z - reach <= this.z0 + width;
  }
}

/** The carvers of a biome: a list, a single one, or up to 1.21.1 either of them under "air". */
export function carversOf(json: Json | undefined): Json[] {
  if (json === undefined || json === null) return [];
  if (typeof json === 'string' || Array.isArray(json)) return [json].flat() as Json[];
  const carver = asObject(json);
  return carver.type === undefined ? carversOf(carver.air) : [carver];
}

/** The settings of a carver. Since 26.3 they are not under "config" any more, and say what was the same for all before. */
export function carverConfig(json: Json): JsonObject {
  const carver = asObject(json);
  if (carver.config !== undefined) return asObject(carver.config);
  return { ...carver, yScale: carver.room_vertical_radius_multiplier ?? asObject(carver.shape).y_scale };
}

type Sample = (random: JavaRandom) => number;
type Carve = (random: JavaRandom, blockX: number, blockZ: number, area: CarvedArea) => void;

interface Carver {
  probability: number;
  carve: Carve;
}

function floatProvider(json: Json): Sample {
  if (typeof json === 'number') return () => json;
  const provider = asObject(json);
  const value = typeof provider.value === 'object' ? asObject(provider.value) : provider; // nested up to 1.20.4
  switch (withoutNamespace(provider.type)) {
    case 'uniform': {
      const min = Number(value.min_inclusive);
      const span = Number(value.max_exclusive) - min;
      return random => min + random.nextFloat() * span;
    }
    case 'trapezoid': {
      const min = Number(value.min);
      const span = Number(value.max) - min;
      const slope = (span - Number(value.plateau)) / 2;
      return random => min + random.nextFloat() * (span - slope) + random.nextFloat() * slope;
    }
    default: return () => Number(value.value ?? value.mean ?? 0);
  }
}

function intProvider(json: Json): Sample {
  if (typeof json === 'number') return () => json;
  const provider = asObject(json);
  const min = Number(provider.min_inclusive ?? provider.value ?? 0);
  const span = Number(provider.max_inclusive ?? min) - min + 1;
  switch (withoutNamespace(provider.type)) {
    case 'uniform': return random => min + random.nextInt(span);
    case 'biased_to_bottom': return random => min + random.nextInt(random.nextInt(span) + 1);
    case 'very_biased_to_bottom': return random => min + random.nextInt(random.nextInt(random.nextInt(span) + 1) + 1);
    default: return () => min;
  }
}

class CarverCompiler {
  private readonly config: DimensionConfig;

  constructor(config: DimensionConfig) {
    this.config = config;
  }

  compile(json: Json): Carver | null {
    const { type } = asObject(json);
    const config = carverConfig(json);
    const probability = Number(config.probability ?? 0);
    if (!(probability > 0)) return null;
    switch (withoutNamespace(type)) {
      case 'cave': return { probability, carve: this.cave(config, false) };
      case 'nether_cave': return { probability, carve: this.cave(config, true) };
      case 'canyon': return { probability, carve: this.canyon(config) };
      default: return null;
    }
  }

  private anchor(json: Json): number {
    const anchor = asObject(json);
    const { minY, height } = this.config;
    if (anchor.above_bottom !== undefined) return minY + Number(anchor.above_bottom);
    if (anchor.below_top !== undefined) return minY + height - 1 - Number(anchor.below_top);
    return Number(anchor.absolute ?? 0);
  }

  private heightProvider(json: Json): Sample {
    const provider = asObject(json);
    if (provider.min_inclusive === undefined) {
      const y = this.anchor(provider.value ?? json);
      return () => y;
    }
    const min = this.anchor(provider.min_inclusive);
    const span = this.anchor(provider.max_inclusive) - min + 1;
    return random => (span > 1 ? min + random.nextInt(span) : min);
  }

  private cave(config: JsonObject, isNether: boolean): Carve {
    const count = intProvider(config.count ?? { type: 'very_biased_to_bottom', min_inclusive: 0, max_inclusive: isNether ? 9 : 14 });
    const thicknessOf = floatProvider(config.thickness ?? { type: 'trapezoid', min: 0, max: isNether ? 6 : 3, plateau: isNether ? 2 : 1 });
    const isSometimesThick = config.thickness === undefined ? !isNether : config.weird_thickness_bias === true;
    const startTall = floatProvider(config.start_vertical_radius_multiplier ?? (isNether ? 5 : 1));
    const startY = this.heightProvider(config.y);
    const wide = floatProvider(config.horizontal_radius_multiplier);
    const tall = floatProvider(config.vertical_radius_multiplier);
    const floor = floatProvider(config.floor_level);
    const roomScale = floatProvider(config.yScale);
    return (random, blockX, blockZ, area) => {
      const caves = count(random);
      for (let n = 0; n < caves; n += 1) {
        const x = blockX + random.nextInt(16);
        const y = startY(random);
        const z = blockZ + random.nextInt(16);
        const radiusFactor = wide(random);
        const heightFactor = tall(random);
        const startFactor = startTall(random);
        const floorLevel = floor(random);
        const skip: Skip = (dx, dy, dz) => dy <= floorLevel || dx * dx + dy * dy + dz * dz >= 1;
        let tunnels = 1;
        if (random.nextInt(4) === 0) {
          const scale = roomScale(random);
          const radius = 1.5 + 1 + random.nextFloat() * 6;
          area.dig(x + 1, y, z, radius, radius * scale, skip);
          tunnels += random.nextInt(4);
        }
        for (let t = 0; t < tunnels; t += 1) {
          const yaw = random.nextFloat() * Math.PI * 2;
          const pitch = (random.nextFloat() - 0.5) / 4;
          let thickness = thicknessOf(random);
          if (isSometimesThick && random.nextInt(10) === 0) thickness *= random.nextFloat() * random.nextFloat() * 3 + 1;
          const length = MAX_LENGTH - random.nextInt(MAX_LENGTH / 4);
          this.tunnel(
            random.fork(), x, y, z, radiusFactor, heightFactor, thickness, yaw, pitch, 0, length, startFactor, area, skip,
          );
        }
      }
    };
  }

  private tunnel(
    random: JavaRandom, x: number, y: number, z: number, radiusFactor: number, heightFactor: number,
    thickness: number, yaw: number, pitch: number, from: number, length: number, scale: number,
    area: CarvedArea, skip: Skip,
  ) {
    const fork = random.nextInt(length >> 1) + (length >> 2);
    const isSteep = random.nextInt(6) === 0;
    let turn = 0;
    let tilt = 0;
    for (let step = from; step < length; step += 1) {
      if (!area.isNear(x, z, length - step + thickness + 18)) return;
      const radius = 1.5 + Math.sin((Math.PI * step) / length) * thickness;
      const flat = Math.cos(pitch);
      x += Math.cos(yaw) * flat;
      y += Math.sin(pitch);
      z += Math.sin(yaw) * flat;
      pitch = pitch * (isSteep ? 0.92 : 0.7) + tilt * 0.1;
      yaw += turn * 0.1;
      tilt = tilt * 0.9 + (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 2;
      turn = turn * 0.75 + (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 4;
      if (step === fork && thickness > 1) {
        for (const side of [-1, 1]) {
          const child = random.fork();
          const childThickness = random.nextFloat() * 0.5 + 0.5;
          this.tunnel(
            child, x, y, z, radiusFactor, heightFactor, childThickness,
            yaw + (side * Math.PI) / 2, pitch / 3, step, length, 1, area, skip,
          );
        }
        return;
      }
      if (random.nextInt(4) !== 0) area.dig(x, y, z, radius * radiusFactor, radius * scale * heightFactor, skip);
    }
  }

  private canyon(config: JsonObject): Carve {
    const { minY, height } = this.config;
    const shape = asObject(config.shape);
    const startY = this.heightProvider(config.y);
    const rotation = floatProvider(config.vertical_rotation);
    const yScale = floatProvider(config.yScale);
    const thicknessOf = floatProvider(shape.thickness);
    const lengthOf = floatProvider(shape.distance_factor);
    const wide = floatProvider(shape.horizontal_radius_factor);
    const tall = Number(shape.vertical_radius_default_factor ?? 1);
    const tallCentre = Number(shape.vertical_radius_center_factor ?? 0);
    const smoothness = Math.max(1, Number(shape.width_smoothness ?? 3));
    return (parent, blockX, blockZ, area) => {
      let x = blockX + parent.nextInt(16);
      let y = startY(parent);
      let z = blockZ + parent.nextInt(16);
      let yaw = parent.nextFloat() * Math.PI * 2;
      let pitch = rotation(parent);
      const scale = yScale(parent);
      const thickness = thicknessOf(parent);
      const length = Math.floor(MAX_LENGTH * lengthOf(parent));
      const random = parent.fork();
      if (!area.isNear(x, z, length + thickness + 18)) return;

      // Ravine walls jut in and out with height.
      const widths = new Float64Array(height);
      let width = 1;
      for (let i = 0; i < height; i += 1) {
        if (i === 0 || random.nextInt(smoothness) === 0) width = 1 + random.nextFloat() * random.nextFloat();
        widths[i] = width * width;
      }
      const skip: Skip = (dx, dy, dz, by) =>
        (dx * dx + dz * dz) * widths[Math.max(0, by - minY - 1)] + (dy * dy) / 6 >= 1;

      let turn = 0;
      let tilt = 0;
      for (let step = 0; step < length; step += 1) {
        const base = 1.5 + Math.sin((step * Math.PI) / length) * thickness;
        const radius = base * wide(random);
        const middle = 1 - Math.abs(0.5 - step / length) * 2;
        const radiusY = (tall + tallCentre * middle) * base * scale * (0.75 + random.nextFloat() * 0.25);
        const flat = Math.cos(pitch);
        x += Math.cos(yaw) * flat;
        y += Math.sin(pitch);
        z += Math.sin(yaw) * flat;
        pitch = pitch * 0.7 + tilt * 0.05;
        yaw += turn * 0.05;
        tilt = tilt * 0.8 + (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 2;
        turn = turn * 0.5 + (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 4;
        if (random.nextInt(4) !== 0) area.dig(x, y, z, radius, radiusY, skip);
      }
    };
  }
}

export class CaveCarver {
  private readonly config: DimensionConfig;
  private readonly sampler: BiomeSampler;
  private readonly seed: bigint;
  /** Per biome. */
  private readonly carvers: (Carver | null)[][];
  private readonly maxCount: number;
  /** Two numbers per position in a biome's list of carvers, mixed into the seeds of chunks. */
  private readonly factors: [bigint, bigint][];
  private readonly random = new JavaRandom();
  /** Biomes of chunks; neighbouring tiles ask for mostly the same. */
  private readonly chunkBiomes = new Map<number, number>();

  constructor(config: DimensionConfig, biomes: Biome[], sampler: BiomeSampler, seed: bigint) {
    this.config = config;
    this.sampler = sampler;
    this.seed = seed;
    const compiler = new CarverCompiler(config);
    const known = new Map<Json, Carver | null>();
    this.carvers = biomes.map(biome => biome.carvers.map(reference => {
      const json = typeof reference === 'string' ? config.carvers[withNamespace(reference)] : reference;
      if (!known.has(json)) known.set(json, compiler.compile(json));
      return known.get(json)!;
    }));
    const hasAny = this.carvers.some(list => list.some(Boolean));
    this.maxCount = hasAny ? Math.max(...this.carvers.map(list => list.length)) : 0;
    this.factors = Array.from({ length: this.maxCount }, (_, index) => {
      this.random.seedWith(seed + BigInt(index));
      return [this.random.nextLong(), this.random.nextLong()];
    });
  }

  private biomeOf(cx: number, cz: number): number {
    const key = cx * 2 ** 26 + cz;
    let biome = this.chunkBiomes.get(key);
    if (biome === undefined) {
      if (this.chunkBiomes.size > 50_000) this.chunkBiomes.clear();
      this.chunkBiomes.set(key, (biome = this.sampler.at(cx * 16, 0, cz * 16)));
    }
    return biome;
  }

  /** What is carved out of `size` × `size` columns, `step` blocks apart, or null if nothing can be. */
  carve(x0: number, z0: number, step: number, size: number): CarvedArea | null {
    if (this.maxCount === 0) return null;
    const { config, random } = this;
    const area = new CarvedArea(x0, z0, step, size, config.minY, config.height);
    const lastX = ((x0 + size * step - 1) >> 4) + RANGE;
    const lastZ = ((z0 + size * step - 1) >> 4) + RANGE;
    for (let cx = (x0 >> 4) - RANGE; cx <= lastX; cx += 1) {
      for (let cz = (z0 >> 4) - RANGE; cz <= lastZ; cz += 1) {
        const carvers = this.carvers[this.biomeOf(cx, cz)];
        carvers.forEach((carver, index) => {
          if (!carver) return;
          const [a, b] = this.factors[index];
          random.seedWith((BigInt(cx) * a) ^ (BigInt(cz) * b) ^ (this.seed + BigInt(index)));
          if (random.nextFloat() <= carver.probability) carver.carve(random, cx * 16, cz * 16, area);
        });
      }
    }
    return area;
  }
}
