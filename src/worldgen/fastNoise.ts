/** Flattened versions of deepslate's noises: same results, several times faster. */
import type { BlendedNoise, NormalNoise, SimplexNoise } from 'deepslate/worldgen';

// Gradient vectors, see SimplexNoise.GRADIENT.
export const GX = new Float64Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0]);
export const GY = new Float64Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1]);
export const GZ = new Float64Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1]);

const WRAP = 3.3554432e7;
const wrap = (value: number) => (value < WRAP / 2 && value >= -WRAP / 2 ? value : value - Math.floor(value / WRAP + 0.5) * WRAP);

/** deepslate's ImprovedNoise. */
interface RawOctave {
  p: ArrayLike<number>;
  xo: number;
  yo: number;
  zo: number;
}

interface RawPerlin {
  noiseLevels: (RawOctave | undefined)[];
  amplitudes: number[];
  lowestFreqInputFactor: number;
  lowestFreqValueFactor: number;
}

export class Octave {
  readonly p = new Uint8Array(256);
  readonly xo: number;
  readonly yo: number;
  readonly zo: number;

  constructor(raw: RawOctave) {
    for (let i = 0; i < 256; i += 1) this.p[i] = raw.p[i] & 255;
    this.xo = raw.xo;
    this.yo = raw.yo;
    this.zo = raw.zo;
  }

  sample(px: number, py: number, pz: number, yScale: number, yLimit: number): number {
    const { p } = this;
    const x = px + this.xo;
    const y = py + this.yo;
    const z = pz + this.zo;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const d = x - x0;
    const g = y - y0;
    const f = z - z0;
    let e = g;
    if (yScale !== 0) {
      const t = yLimit >= 0 && yLimit < g ? yLimit : g;
      e = g - Math.floor(t / yScale + 1e-7) * yScale;
    }
    const h = p[x0 & 255];
    const i = p[(x0 + 1) & 255];
    const j = p[(h + y0) & 255] + z0;
    const k = p[(h + y0 + 1) & 255] + z0;
    const l = p[(i + y0) & 255] + z0;
    const m = p[(i + y0 + 1) & 255] + z0;
    const d1 = d - 1;
    const e1 = e - 1;
    const f1 = f - 1;
    let q = p[j & 255] & 15;
    const n000 = GX[q] * d + GY[q] * e + GZ[q] * f;
    q = p[l & 255] & 15;
    const n100 = GX[q] * d1 + GY[q] * e + GZ[q] * f;
    q = p[k & 255] & 15;
    const n010 = GX[q] * d + GY[q] * e1 + GZ[q] * f;
    q = p[m & 255] & 15;
    const n110 = GX[q] * d1 + GY[q] * e1 + GZ[q] * f;
    q = p[(j + 1) & 255] & 15;
    const n001 = GX[q] * d + GY[q] * e + GZ[q] * f1;
    q = p[(l + 1) & 255] & 15;
    const n101 = GX[q] * d1 + GY[q] * e + GZ[q] * f1;
    q = p[(k + 1) & 255] & 15;
    const n011 = GX[q] * d + GY[q] * e1 + GZ[q] * f1;
    q = p[(m + 1) & 255] & 15;
    const n111 = GX[q] * d1 + GY[q] * e1 + GZ[q] * f1;
    const u = d * d * d * (d * (d * 6 - 15) + 10);
    const v = g * g * g * (g * (g * 6 - 15) + 10);
    const w = f * f * f * (f * (f * 6 - 15) + 10);
    const a0 = n000 + u * (n100 - n000);
    const a1 = n010 + u * (n110 - n010);
    const b0 = n001 + u * (n101 - n001);
    const b1 = n011 + u * (n111 - n011);
    const a = a0 + v * (a1 - a0);
    const b = b0 + v * (b1 - b0);
    return a + w * (b - a);
  }
}

/** An octave at Y = 0. Blending along Y is done once for every pair of gradients, which leaves four corners of eight. */
class FlatOctave {
  readonly p: Uint8Array;
  readonly xo: number;
  readonly zo: number;
  /** Per X: the hash below and above. */
  readonly lower = new Uint8Array(256);
  readonly upper = new Uint8Array(256);
  /** Blended gradient per pair of hashes: factors of x and z, and the constant part. */
  readonly gradients = new Float64Array(256 * 4);

  constructor({ p, xo, yo, zo }: Octave) {
    this.p = p;
    this.xo = xo;
    this.zo = zo;
    const y0 = Math.floor(yo);
    const g = yo - y0;
    const v = g * g * g * (g * (g * 6 - 15) + 10);
    for (let i = 0; i < 256; i += 1) {
      this.lower[i] = p[(p[i] + y0) & 255];
      this.upper[i] = p[(p[i] + y0 + 1) & 255];
      const a = i >> 4;
      const b = i & 15;
      this.gradients[i * 4] = GX[a] + v * (GX[b] - GX[a]);
      this.gradients[i * 4 + 1] = GY[a] * g + v * (GY[b] * (g - 1) - GY[a] * g);
      this.gradients[i * 4 + 2] = GZ[a] + v * (GZ[b] - GZ[a]);
    }
  }

  sample(px: number, pz: number): number {
    const { p, lower, upper, gradients: t } = this;
    const x = px + this.xo;
    const z = pz + this.zo;
    const x0 = Math.floor(x);
    const z0 = Math.floor(z);
    const d = x - x0;
    const f = z - z0;
    const i = x0 & 255;
    const j = (x0 + 1) & 255;
    const lo0 = lower[i] + z0;
    const hi0 = upper[i] + z0;
    const lo1 = lower[j] + z0;
    const hi1 = upper[j] + z0;
    let q = ((p[lo0 & 255] & 15) << 6) | ((p[hi0 & 255] & 15) << 2);
    const n00 = t[q] * d + t[q + 1] + t[q + 2] * f;
    q = ((p[lo1 & 255] & 15) << 6) | ((p[hi1 & 255] & 15) << 2);
    const n10 = t[q] * (d - 1) + t[q + 1] + t[q + 2] * f;
    q = ((p[(lo0 + 1) & 255] & 15) << 6) | ((p[(hi0 + 1) & 255] & 15) << 2);
    const n01 = t[q] * d + t[q + 1] + t[q + 2] * (f - 1);
    q = ((p[(lo1 + 1) & 255] & 15) << 6) | ((p[(hi1 + 1) & 255] & 15) << 2);
    const n11 = t[q] * (d - 1) + t[q + 1] + t[q + 2] * (f - 1);
    const u = d * d * d * (d * (d * 6 - 15) + 10);
    const w = f * f * f * (f * (f * 6 - 15) + 10);
    const a = n00 + u * (n10 - n00);
    const b = n01 + u * (n11 - n01);
    return a + w * (b - a);
  }
}

export class FastNormalNoise {
  readonly maxValue: number;
  readonly octaves: Octave[] = [];
  readonly frequencies: number[] = [];
  readonly amplitudes: number[] = [];

  constructor(noise: NormalNoise) {
    const { first, second, valueFactor } = noise as unknown as {
      first: RawPerlin;
      second: RawPerlin;
      valueFactor: number;
    };
    this.maxValue = noise.maxValue;
    for (const [perlin, inputFactor] of [[first, 1], [second, 1.0181268882175227]] as const) {
      let frequency = perlin.lowestFreqInputFactor * inputFactor;
      let amplitude = perlin.lowestFreqValueFactor * valueFactor;
      for (let i = 0; i < perlin.noiseLevels.length; i += 1) {
        const level = perlin.noiseLevels[i];
        if (level) {
          this.octaves.push(new Octave(level));
          this.frequencies.push(frequency);
          this.amplitudes.push(amplitude * perlin.amplitudes[i]);
        }
        frequency *= 2;
        amplitude /= 2;
      }
    }
  }

  private flatOctaves?: FlatOctave[];

  /** The octaves as `flat` uses them. */
  flattened(): FlatOctave[] {
    return (this.flatOctaves ??= this.octaves.map(octave => new FlatOctave(octave)));
  }

  /** Same as `sample` at Y = 0, but faster. */
  flat(x: number, z: number): number {
    const octaves = this.flatOctaves ?? this.flattened();
    const { frequencies, amplitudes } = this;
    let value = 0;
    for (let i = 0; i < octaves.length; i += 1) {
      const f = frequencies[i];
      value += amplitudes[i] * octaves[i].sample(wrap(x * f), wrap(z * f));
    }
    return value;
  }

  sample(x: number, y: number, z: number): number {
    const { octaves, frequencies, amplitudes } = this;
    let value = 0;
    for (let i = 0; i < octaves.length; i += 1) {
      const f = frequencies[i];
      value += amplitudes[i] * octaves[i].sample(wrap(x * f), wrap(y * f), wrap(z * f), 0, 0);
    }
    return value;
  }
}

export class FastBlendedNoise {
  readonly main: Octave[];
  readonly min: Octave[];
  readonly max: Octave[];
  readonly xzMultiplier: number;
  readonly yMultiplier: number;
  readonly xzFactor: number;
  readonly yFactor: number;
  readonly smear: number;

  constructor(noise: BlendedNoise) {
    const raw = noise as unknown as {
      minLimitNoise: RawPerlin;
      maxLimitNoise: RawPerlin;
      mainNoise: RawPerlin;
      xzMultiplier: number;
      yMultiplier: number;
      xzFactor: number;
      yFactor: number;
      smearScaleMultiplier: number;
    };
    const octaves = (perlin: RawPerlin) => perlin.noiseLevels.map(level => new Octave(level!)).reverse();
    this.main = octaves(raw.mainNoise);
    this.min = octaves(raw.minLimitNoise);
    this.max = octaves(raw.maxLimitNoise);
    this.xzMultiplier = raw.xzMultiplier;
    this.yMultiplier = raw.yMultiplier;
    this.xzFactor = raw.xzFactor;
    this.yFactor = raw.yFactor;
    this.smear = raw.yMultiplier * raw.smearScaleMultiplier;
  }

  sample(x: number, y: number, z: number): number {
    const sx = x * this.xzMultiplier;
    const sy = y * this.yMultiplier;
    const sz = z * this.xzMultiplier;
    const fx = sx / this.xzFactor;
    const fy = sy / this.yFactor;
    const fz = sz / this.xzFactor;
    const factoredSmear = this.smear / this.yFactor;
    let blend = 0;
    let factor = 1;
    for (let i = 0; i < 8; i += 1) {
      blend += this.main[i].sample(
        wrap(fx * factor), wrap(fy * factor), wrap(fz * factor), factoredSmear * factor, fy * factor,
      ) / factor;
      factor /= 2;
    }
    blend = (blend / 10 + 1) / 2;
    const { smear } = this;
    let low = 0;
    let high = 0;
    factor = 1;
    for (let i = 0; i < 16; i += 1) {
      const xx = wrap(sx * factor);
      const yy = wrap(sy * factor);
      const zz = wrap(sz * factor);
      const limit = sy * factor;
      if (blend < 1) low += this.min[i].sample(xx, yy, zz, smear * factor, limit) / factor;
      if (blend > 0) high += this.max[i].sample(xx, yy, zz, smear * factor, limit) / factor;
      factor /= 2;
    }
    const t = Math.min(1, Math.max(0, blend));
    return (low / 512 + t * (high / 512 - low / 512)) / 128;
  }
}

/** Every gradient dot product lies in [-2, 2], and so does the sum of all octaves after scaling. */
export const BLENDED_NOISE_MAX = 1.5;

const ISLAND_CACHE = 512;

/** Per place: which place it is about, and whether an island lies there. Columns share most of the islands around them. */
interface IslandCache {
  keys: Float64Array;
  found: Uint8Array;
}

const islandCaches = new WeakMap<SimplexNoise, IslandCache>();

function islandCacheOf(noise: SimplexNoise): IslandCache {
  let cache = islandCaches.get(noise);
  if (!cache) {
    const size = ISLAND_CACHE * ISLAND_CACHE;
    cache = { keys: new Float64Array(size).fill(NaN), found: new Uint8Array(size) };
    islandCaches.set(noise, cache);
  }
  return cache;
}

function hasIsland({ keys, found }: IslandCache, noise: SimplexNoise, x: number, z: number): boolean {
  const at = (x & (ISLAND_CACHE - 1)) * ISLAND_CACHE + (z & (ISLAND_CACHE - 1));
  const key = x * 67108864 + z;
  if (keys[at] !== key) {
    keys[at] = key;
    found[at] = noise.sample2D(x, z) < -0.9 ? 1 : 0;
  }
  return found[at] === 1;
}

const clampIsland = (value: number) => Math.min(80, Math.max(-100, value));

/**
 * The End's island shape. Vanilla truncates its integer divisions toward zero and measures the distance to an island
 * as `x - 2 * offset`; deepslate floors and adds, which distorts the outer islands, so its version is not used.
 */
export function endIslands(noise: SimplexNoise, blockX: number, blockZ: number): number {
  const { fround } = Math;
  const x = Math.trunc(blockX / 8);
  const z = Math.trunc(blockZ / 8);
  const halfX = Math.trunc(x / 2);
  const halfZ = Math.trunc(z / 2);
  let height = clampIsland(100 - Math.sqrt(x * x + z * z) * 8);
  const cache = islandCacheOf(noise);
  for (let i = -12; i <= 12; i += 1) {
    for (let j = -12; j <= 12; j += 1) {
      const islandX = halfX + i;
      const islandZ = halfZ + j;
      if (islandX * islandX + islandZ * islandZ <= 4096) continue;
      if (!hasIsland(cache, noise, islandX, islandZ)) continue;
      // Minecraft computes this in single precision, which rounds far away from the centre.
      const size = (fround(fround(Math.abs(islandX) * 3439) + fround(Math.abs(islandZ) * 147)) % 13) + 9;
      const dx = (x % 2) - i * 2;
      const dz = (z % 2) - j * 2;
      height = Math.max(height, clampIsland(100 - Math.sqrt(dx * dx + dz * dz) * size));
    }
  }
  return (height - 8) / 128;
}
