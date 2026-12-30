/** Turns the blocks of a building into quads and into a picture from above. */
import { toLinear } from '../worldgen/palette.ts';
import type { QuadData, Rgb } from '../worldgen/types.ts';
import type { Grid } from './Grid.ts';
import type { Paint, Shape, Shapes } from './shapes.ts';
import { PARTS, type Building, type Plan } from './types.ts';

export type Paints = Record<Exclude<Paint, 'none'>, Rgb>;

export interface Scene {
  /** Whether there is a roof over everything, so that buildings always are below something. */
  hasCeiling: boolean;
  /** Y above the ground, or above the water. */
  heightAt(x: number, z: number, withFluid: boolean): number;
  /** Below this, water is part of the terrain. */
  seaLevel: number;
  layer: number | null;
  /** Whether to draw it from above, or else in 3D. */
  isMap: boolean;
  /** Where the icon is. */
  x: number;
  z: number;
}

const WHITE: Rgb = [255, 255, 255];
const PAINTS: Record<Paint, number> = { none: 0, grass: 1, foliage: 2, water: 3 };
/** On the map: of blocks below water, and of those below the ground while the world is cut near them. */
const WATER_ALPHA = 90;
const GROUND_ALPHA = 150;
/** The map shows what is below the ground if the world is cut at most this far above or below the structure. */
const CUT_REACH = 5;
/** How far from its icon the height of a building counts. */
const ICON_REACH = 8;
/** Quads hold positions in 16 bits. */
const MAX_REACH = 1900;
/** Per way a quad faces: the axes of its normal, its width and its height. */
const AXES = [[1, 0, 2], [1, 0, 2], [0, 2, 1], [0, 2, 1], [2, 0, 1], [2, 0, 1]] as const;
const STEPS = [[0, 1, 0], [0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]] as const;

/** Grows as needed. */
class Quads {
  private places = new Int16Array(4096);
  private sizes = new Uint16Array(2048);
  private colors = new Uint8Array(4096);
  count = 0;

  add(x: number, y: number, z: number, width: number, height: number, layer: number, color: Rgb, face: number): number {
    if ((this.count + 1) * 4 > this.places.length) {
      const grow = <T extends Int16Array | Uint16Array | Uint8Array>(old: T): T => {
        const larger = new (old.constructor as new (size: number) => T)(old.length * 2);
        larger.set(old);
        return larger;
      };
      this.places = grow(this.places);
      this.sizes = grow(this.sizes);
      this.colors = grow(this.colors);
    }
    const at = this.count * 4;
    this.places.set([x, y, z, width], at);
    this.sizes.set([height, layer], this.count * 2);
    this.colors.set([Math.round(color[0]), Math.round(color[1]), Math.round(color[2]), face], at);
    return this.count++;
  }

  widen(quad: number, by: number) {
    this.places[quad * 4 + 3] += by;
  }

  finish(low: number, high: number): QuadData {
    return {
      places: this.places.slice(0, this.count * 4), sizes: this.sizes.slice(0, this.count * 2), colors: this.colors.slice(0, this.count * 4), low, high,
    };
  }
}

/** Null if there is nothing to see. */
export async function drawBuilding(grid: Grid, shapes: Shapes, paints: Paints, scene: Scene): Promise<Building | null> {
  const { layer, seaLevel, isMap } = scene;
  const looks: Shape[] = await Promise.all(grid.states.map(state => shapes.of(state)));
  const isWater = grid.states.map(({ name }) => name === 'minecraft:water');
  const isThere = (y: number, number: number) => number > 0 && looks[number].parts.length > 0 && !(isWater[number] && y < seaLevel);
  const isShown = (y: number, number: number) => (layer === null || y <= layer) && isThere(y, number);

  let [bottom, roof] = [Infinity, -Infinity];
  grid.forEach((_x, y, _z, number) => {
    if (!isThere(y, number)) return;
    bottom = Math.min(bottom, y);
    roof = Math.max(roof, y);
  });
  const isCutNear = isMap && layer !== null && layer >= bottom - CUT_REACH && layer <= roof + CUT_REACH;
  // Cut right below it, the map shows its floor.
  const isPlanned = (y: number, number: number) => isShown(y, number) || (isCutNear && y === bottom && isThere(y, number));

  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  grid.forEach((x, y, z, number) => {
    if (!isPlanned(y, number)) return;
    [x, y, z].forEach((value, i) => {
      low[i] = Math.min(low[i], value);
      high[i] = Math.max(high[i], value + 1);
    });
  });
  if (low[0] === Infinity) return null;
  for (const i of [0, 2]) {
    // Nothing of Minecraft is as large.
    if (high[i] - low[i] > MAX_REACH) high[i] = low[i] + MAX_REACH;
  }

  const linear: Record<Paint, Rgb> = { none: WHITE, grass: toLinear(paints.grass), foliage: toLinear(paints.foliage), water: toLinear(paints.water) };
  const quads = new Quads();
  /** The last quad of each row, to make it longer. */
  const rows = new Map<number, { quad: number; end: number }>();
  if (!isMap) grid.forEach((x, y, z, number) => {
    if (!isShown(y, number) || x >= high[0] || z >= high[2]) return;
    const base = [(x - low[0]) * PARTS, (y - low[1]) * PARTS, (z - low[2]) * PARTS];
    for (const { from, to, faces } of looks[number].parts) {
      for (let face = 0; face < 6; face += 1) {
        const look = faces[face];
        if (!look) continue;
        const [normal, across, along] = AXES[face];
        const isPositive = face === 0 || face === 3 || face === 5;
        const plane = isPositive ? to[normal] : from[normal];
        if (plane === (isPositive ? PARTS : 0)) {
          const [dx, dy, dz] = STEPS[face];
          const next = grid.get(x + dx, y + dy, z + dz);
          if (next > 0 && isShown(y + dy, next) && (looks[next].isOpaque || (next === number && isWater[number]))) continue;
        }
        const width = to[across] - from[across];
        const height = to[along] - from[along];
        if (width <= 0 || height <= 0) continue;
        const start = [base[0] + from[0], base[1] + from[1], base[2] + from[2]];
        start[normal] = base[normal] + plane;
        const isLong = width === PARTS;
        // All of it in one number, which is much faster than a text: 15, 15, 5, 11, 2 and 3 bits.
        const key = isLong ? ((((start[normal] * 2 ** 15 + start[along]) * 2 ** 5 + height) * 2 ** 11 + look.layer) * 4 + PAINTS[look.paint]) * 8 + face : 0;
        const row = isLong ? rows.get(key) : undefined;
        if (row && row.end === start[across]) {
          quads.widen(row.quad, width);
          row.end += width;
          continue;
        }
        const quad = quads.add(start[0], start[1], start[2], width, height, look.layer, linear[look.paint], face);
        if (isLong) rows.set(key, { quad, end: start[across] + width });
      }
    }
  });

  let plan: Plan | null = null;
  let top: number | null = null;
  if (isMap) [plan, top] = drawPlan(grid, looks, paints, scene, isPlanned, isCutNear, low, high);
  else {
    grid.forEach((x, y, z, number) => {
      if (isShown(y, number) && Math.abs(x - scene.x) <= ICON_REACH && Math.abs(z - scene.z) <= ICON_REACH) top = Math.max(top ?? -Infinity, y + 1);
    });
    const ground = Math.min(scene.heightAt(scene.x, scene.z, true), (layer ?? Infinity) + 1);
    if (top !== null && top < ground && !scene.hasCeiling) top = null;
  }
  const size = high.map((value, i) => value - low[i]);
  return {
    x: low[0], y: low[1], z: low[2],
    quads: quads.count > 0 ? quads.finish(0, size[1] * PARTS) : null,
    middle: size.map(value => value / 2) as [number, number, number],
    reach: Math.hypot(...size) / 2 + 1,
    plan, top,
  };
}

function drawPlan(
  grid: Grid, looks: Shape[], paints: Paints, scene: Scene, isPlanned: (y: number, number: number) => boolean, isCutNear: boolean, low: number[], high: number[],
): [Plan | null, number | null] {
  const [width, depth] = [high[0] - low[0], high[2] - low[2]];
  const tops = new Int16Array(width * depth).fill(-32768);
  const numbers = new Uint16Array(width * depth);
  grid.forEach((x, y, z, number) => {
    const at = (z - low[2]) * width + x - low[0];
    if (x >= high[0] || z >= high[2] || y <= tops[at] || !isPlanned(y, number)) return;
    tops[at] = y;
    numbers[at] = number;
  });
  const pixels = new Uint8ClampedArray(width * depth * 4);
  let top: number | null = null;
  let isEmpty = true;
  for (let j = 0; j < depth; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const at = j * width + i;
      if (numbers[at] === 0) continue;
      const [x, y, z] = [low[0] + i, tops[at], low[2] + j];
      const { parts } = looks[numbers[at]];
      const highest = parts.reduce((best, part) => (part.to[1] > best.to[1] ? part : best));
      const face = highest.faces.find(Boolean)!;
      const paint = face.paint === 'none' ? WHITE : paints[face.paint];
      // Lit from the north-west, as the map is.
      const north = j > 0 && numbers[at - width] > 0 ? tops[at - width] : y;
      const west = i > 0 && numbers[at - 1] > 0 ? tops[at - 1] : y;
      const light = 1 + Math.max(-0.28, Math.min(0.22, (y - north + (y - west)) * 0.07));
      const cut = (scene.layer ?? Infinity) + 1;
      const isCovered = y < Math.min(scene.heightAt(x, z, true), cut) - 1;
      const isBuried = y < Math.min(scene.heightAt(x, z, false), cut) - 1 || y >= cut;
      if (!isBuried || isCutNear) {
        pixels.set([...face.color.map((value, c) => (value * paint[c] * light) / 255), isBuried ? GROUND_ALPHA : isCovered ? WATER_ALPHA : 255], at * 4);
        isEmpty = false;
      }
      if (y < cut && (!isCovered || scene.hasCeiling) && Math.abs(x - scene.x) <= ICON_REACH && Math.abs(z - scene.z) <= ICON_REACH) top = Math.max(top ?? -Infinity, y + 1);
    }
  }
  return [isEmpty ? null : { x: low[0], z: low[2], width, depth, pixels }, top];
}
