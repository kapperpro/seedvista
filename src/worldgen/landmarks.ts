/** Things Minecraft places after the terrain: the pillars, fountain and platform of the End, and basalt deltas. */
import { hash } from './hash.ts';
import { JavaRandom } from './javaRandom.ts';

/** Part of a column, from one Y up to another. Without a block, it is dug out. */
export interface Span {
  from: number;
  to: number;
  block: string | null;
}

const block = (id: string) => `minecraft:${id}`;
export const END_BLOCKS = ['obsidian', 'bedrock', 'end_stone', 'amethyst_block'].map(block);
export const DELTA_BIOME = block('basalt_deltas');
export const DELTA_BLOCKS = ['basalt', 'magma_block', 'lava'].map(block);

interface Pillar {
  x: number;
  z: number;
  radius: number;
  height: number;
}

/** How far from the centre of the End there is anything, in blocks. */
export const END_REACH = 110;

/** The pillars of the End, which depend on the seed as in Minecraft. */
export function endPillars(seed: bigint): Pillar[] {
  const key = new JavaRandom().seedWith(seed).nextLong() & 65535n;
  const random = new JavaRandom().seedWith(key);
  const sizes = Array.from({ length: 10 }, (_, i) => i);
  for (let i = 10; i > 1; i -= 1) {
    const other = random.nextInt(i);
    [sizes[i - 1], sizes[other]] = [sizes[other], sizes[i - 1]];
  }
  return sizes.map((size, i) => {
    const angle = 2 * (-Math.PI + (Math.PI / 10) * i);
    return { x: Math.floor(42 * Math.cos(angle)), z: Math.floor(42 * Math.sin(angle)), radius: 2 + Math.floor(size / 3), height: 76 + size * 3 };
  });
}

/** What stands in a column of the End, `step` blocks wide. `centre` is the height of the island's middle, if known. */
export function endSpans(pillars: Pillar[], minY: number, x: number, z: number, step: number, centre: number | null): Span[] {
  // The block of the column that is closest to a place.
  const nearest = (from: number, target: number) => Math.max(from, Math.min(from + step - 1, target));
  const spans: Span[] = [];
  for (const pillar of pillars) {
    const dx = nearest(x, pillar.x) - pillar.x;
    const dz = nearest(z, pillar.z) - pillar.z;
    if (dx * dx + dz * dz > pillar.radius * pillar.radius + 1) continue;
    spans.push({ from: minY, to: pillar.height, block: block('obsidian') });
    if (dx === 0 && dz === 0) {
      spans.push({ from: pillar.height, to: pillar.height + 1, block: block('bedrock') });
      spans.push({ from: pillar.height + 1, to: pillar.height + 3, block: block('amethyst_block') });
    }
  }
  if (Math.abs(nearest(x, 100) - 100) <= 2 && Math.abs(nearest(z, 0)) <= 2) {
    spans.push({ from: 48, to: 49, block: block('obsidian') }, { from: 49, to: 52, block: null });
  }
  if (centre !== null) {
    const dx = nearest(x, 0);
    const dz = nearest(z, 0);
    const flat = dx * dx + dz * dz;
    const below = Math.sqrt(flat + 1);
    if (below < 3.5) spans.push({ from: centre - 2, to: centre - 1, block: block(below < 2.5 ? 'bedrock' : 'end_stone') });
    if (Math.sqrt(flat) < 3.5) {
      spans.push({ from: centre - 1, to: centre + 31, block: null });
      if (flat >= 6.25) spans.push({ from: centre - 1, to: centre, block: block('bedrock') });
    }
    if (flat === 0) spans.push({ from: centre - 1, to: centre + 3, block: block('bedrock') });
  }
  return spans;
}

/** Columns of an area that features of basalt deltas are placed in. */
export interface DeltaArea {
  x0: number;
  z0: number;
  step: number;
  size: number;
  /** Whether a column may become part of a pool. */
  isClear: (at: number) => boolean;
  isDelta: (at: number) => boolean;
}

/**
 * Pools of lava with their rims of magma, and basalt columns. Minecraft's own depend on everything generated before,
 * so as with trees, kinds and amounts are right but single ones are elsewhere.
 */
export function deltaFeatures({ x0, z0, step, size, isClear, isDelta }: DeltaArea, salt: number) {
  const pools = new Uint8Array(size * size);
  const raised = new Uint8Array(size * size);
  const find = (x: number, z: number): number => {
    const i = Math.floor((x - x0) / step);
    const j = Math.floor((z - z0) / step);
    return i < 0 || j < 0 || i >= size || j >= size ? -1 : j * size + i;
  };
  const end = (size - 1) * step;
  for (let cx = (x0 >> 4) - 1; cx <= ((x0 + end) >> 4) + 1; cx += 1) {
    for (let cz = (z0 >> 4) - 1; cz <= ((z0 + end) >> 4) + 1; cz += 1) {
      let rolls = salt * 1000;
      const roll = (bound: number) => Math.floor(hash(cx, cz, (rolls += 1)) * bound);
      for (let n = 0; n < 40; n += 1) {
        const x = cx * 16 + roll(16);
        const z = cz * 16 + roll(16);
        const hasRim = roll(10) > 0;
        const rimX = hasRim ? roll(3) * (roll(2) * 2 - 1) : 0;
        const rimZ = hasRim ? roll(3) * (roll(2) * 2 - 1) : 0;
        const reachX = 3 + roll(5);
        const reachZ = 3 + roll(5);
        for (let dx = -reachX; dx <= reachX; dx += step) {
          for (let dz = -reachZ; dz <= reachZ; dz += step) {
            if (Math.abs(dx) + Math.abs(dz) > Math.max(reachX, reachZ)) continue;
            const rim = find(x + dx, z + dz);
            if (rim >= 0 && pools[rim] === 0 && isClear(rim)) pools[rim] = rimX !== 0 || rimZ !== 0 ? 1 : 2;
            const pool = find(x + dx + rimX, z + dz + rimZ);
            if (pool >= 0 && isClear(pool)) pools[pool] = 2;
          }
        }
      }
      for (let n = 0; n < 6; n += 1) {
        const isLarge = n >= 4;
        const x = cx * 16 + roll(16);
        const z = cz * 16 + roll(16);
        const height = isLarge ? 5 + roll(6) : 1 + roll(4);
        const reach = isLarge ? 2 + roll(2) : 1;
        const spread = Math.min(height, roll(10) > 0 ? 5 : 8);
        const chance = (spread === 8 ? 15 : 50) / (2 * spread + 1) ** 2;
        for (let dx = -spread; dx <= spread; dx += 1) {
          for (let dz = -spread; dz <= spread; dz += 1) {
            const tall = height - Math.abs(dx) - Math.abs(dz);
            if (tall <= 0 || hash(x + dx, z + dz, salt + n) >= chance) continue;
            for (let i = -reach; i <= reach; i += 1) {
              for (let j = -reach; j <= reach; j += 1) {
                const at = find(x + dx + i, z + dz + j);
                const rise = Math.floor(tall - (Math.abs(i) + Math.abs(j)) / 2);
                if (at >= 0 && rise > raised[at] && isDelta(at)) raised[at] = rise;
              }
            }
          }
        }
      }
    }
  }
  return { pools, raised };
}

/** Adds to the solid runs of a column (upper and lower Y of each, from the top down), or takes away from them. */
export function editRuns(runs: number[], from: number, to: number, isSolid: boolean): number[] {
  const result: number[] = [];
  let top = to;
  let bottom = from;
  let isPlaced = !isSolid;
  for (let i = 0; i < runs.length; i += 2) {
    const [high, low] = [runs[i], runs[i + 1]];
    if (!isSolid) {
      if (high > to) result.push(high, Math.max(low, to));
      if (low < from) result.push(Math.min(high, from), low);
    } else if (low > top) result.push(high, low);
    else if (high < bottom) {
      if (!isPlaced) result.push(top, bottom);
      isPlaced = true;
      result.push(high, low);
    } else {
      top = Math.max(top, high);
      bottom = Math.min(bottom, low);
    }
  }
  if (!isPlaced) result.push(top, bottom);
  return result;
}
