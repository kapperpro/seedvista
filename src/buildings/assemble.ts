/** Puts together structures that are made of templates, piece by piece like Minecraft does. */
import { JavaRandom } from '../worldgen/javaRandom.ts';
import type { Box } from '../worldgen/mineshaft.ts';
import type { Position } from '../worldgen/structureData.ts';
import { boxAround, pickWeighted, rotate, type Rotation, type StructureStart } from '../worldgen/structures.ts';
import { asObject, withNamespace, withoutNamespace, type DimensionConfig, type Json, type JsonObject } from '../worldgen/types.ts';
import { turnSide } from './blockState.ts';
import { EMPTY_POOL, isEmptyElement, listProcessors, type Jigsaw, type Library } from './Library.ts';

/** A template at its place. */
export interface Piece {
  template: string;
  corner: Position;
  rotation: Rotation;
  isMirrored?: boolean;
  /** X and Z, in the template, that it turns around. */
  pivot?: [number, number];
  /** Each column is moved to the ground, as streets are. */
  followsGround?: boolean;
  /** Whether air of the template removes what is there. */
  clears?: boolean;
  processors?: JsonObject[];
  /** Share of blocks that are left. */
  integrity?: number;
}

export interface Assembled {
  pieces: Piece[];
  boxes: Box[];
}

export interface Ground {
  config: DimensionConfig;
  seed: bigint;
  /** The Y above the highest block of a column. */
  heightAt(x: number, z: number, withFluid: boolean): number;
  /** The same to within a few blocks, but much faster to find. */
  roughHeightAt(x: number, z: number, withFluid: boolean): number;
}

type Projection = 'rigid' | 'terrain_matching';

/** A piece of a structure of pools, while more are being added to it. */
interface Joined {
  element: JsonObject;
  corner: Position;
  rotation: Rotation;
  box: Box;
  /** Y of the ground, from its lowest block. */
  groundDelta: number;
}

/** Room for pieces: all of a box, apart from what is taken. */
interface Room {
  within: Box;
  taken: Box[];
}

const STEPS: Record<string, Position> = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const OPPOSITE: Record<string, string> = { up: 'down', down: 'up', north: 'south', south: 'north', west: 'east', east: 'west' };
/** Of the place where trees and the like can be put. */
const FEATURE_NAME = 'minecraft:bottom';
const ROTATIONS: Rotation[] = [0, 1, 2, 3];

const plus = (a: Position, b: Position): Position => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const moved = (box: Box, by: Position) => box.map((value, i) => value + by[i % 3]) as Box;
const isInside = ([x, y, z]: Position, box: Box) => x >= box[0] && x <= box[3] && y >= box[1] && y <= box[4] && z >= box[2] && z <= box[5];
const overlaps = (a: Box, b: Box) => a[3] >= b[0] && a[0] <= b[3] && a[4] >= b[1] && a[1] <= b[4] && a[5] >= b[2] && a[2] <= b[5];
const fits = (box: Box, { within, taken }: Room) =>
  box.every((value, i) => (i < 3 ? value >= within[i] : value <= within[i])) && !taken.some(other => overlaps(box, other));
const numberOr = (value: Json, other: number) => (typeof value === 'number' ? value : other);

function shuffled<T>(items: readonly T[], random: JavaRandom): T[] {
  const list = [...items];
  for (let i = list.length; i > 1; i -= 1) {
    const j = random.nextInt(i);
    [list[i - 1], list[j]] = [list[j], list[i - 1]];
  }
  return list;
}

/** Structures may give pools other names, chosen at random. */
function pickAliases(json: Json, seed: bigint, [x, y, z]: Position): Map<string, string> {
  const names = new Map<string, string>();
  if (!Array.isArray(json)) return names;
  const mixed = BigInt.asIntN(64, BigInt(Math.imul(x, 3129871)) ^ (BigInt(z) * 116129781n) ^ BigInt(y));
  const place = BigInt.asIntN(64, mixed * mixed * 42317861n + mixed * 11n) >> 16n;
  const random = new JavaRandom().seedWith(place ^ new JavaRandom().seedWith(seed).nextLong());
  const options = (list: Json) => (Array.isArray(list) ? list.map(asObject).map(({ weight, data }) => ({ weight: numberOr(weight, 1), data })) : []);
  const visit = (binding: JsonObject) => {
    const { type, alias, target, targets, groups } = binding;
    switch (withoutNamespace(type)) {
      case 'direct': names.set(withNamespace(String(alias)), withNamespace(String(target))); break;
      case 'random': {
        const list = options(targets);
        if (list.length > 0) names.set(withNamespace(String(alias)), withNamespace(String(pickWeighted(random, list).data)));
        break;
      }
      case 'random_group': {
        const list = options(groups);
        if (list.length > 0) [pickWeighted(random, list).data].flat().map(asObject).forEach(visit);
        break;
      }
      default:
    }
  };
  json.map(asObject).forEach(visit);
  return names;
}

class PoolAssembler {
  private readonly library: Library;
  private readonly ground: Ground;
  private readonly json: JsonObject;
  private readonly random: JavaRandom;
  private readonly aliases: Map<string, string>;
  private readonly heights = new Map<string, number>();
  private readonly maxHeights = new Map<string, number>();
  private readonly unrolled = new Map<string, JsonObject[]>();

  constructor(library: Library, ground: Ground, { json, random }: StructureStart, origin: Position) {
    this.library = library;
    this.ground = ground;
    this.json = json;
    this.random = random;
    this.aliases = pickAliases(json.pool_aliases, ground.seed, origin);
  }

  run({ at, first }: StructureStart): Joined[] {
    const { json, ground: { config } } = this;
    const { element, corner, rotation } = first!;
    const start: Joined = { element: element!, corner, rotation, box: this.boundsOf(element!, corner, rotation), groundDelta: 1 };
    const joined = [start];
    const maxDepth = numberOr(json.size, 0);
    if (maxDepth <= 0) return joined;
    const { max_distance_from_center: limit, dimension_padding: padding } = json;
    const across = numberOr(limit, numberOr(asObject(limit).horizontal, 80));
    const upwards = numberOr(limit, numberOr(asObject(limit).vertical, 4064));
    const [below, above] = typeof padding === 'number' ? [padding, padding] : [numberOr(asObject(padding).bottom, 0), numberOr(asObject(padding).top, 0)];
    const within: Box = [
      at[0] - across, Math.max(at[1] - upwards, config.minY + below), at[2] - across,
      at[0] + across, Math.min(at[1] + upwards, config.minY + config.height - 1 - above), at[2] + across,
    ];
    const room: Room = { within, taken: [start.box] };
    /** Pieces that may get more, by their priority. */
    const waiting = new Map<number, { piece: Joined; room: Room; depth: number }[]>();
    this.extend(start, room, 0, maxDepth, joined, waiting);
    while (waiting.size > 0) {
      const priority = Math.max(...waiting.keys());
      const queue = waiting.get(priority)!;
      const { piece, room: left, depth } = queue.shift()!;
      if (queue.length === 0) waiting.delete(priority);
      this.extend(piece, left, depth, maxDepth, joined, waiting);
    }
    return joined;
  }

  private extend(
    piece: Joined, around: Room, depth: number, maxDepth: number, joined: Joined[],
    waiting: Map<number, { piece: Joined; room: Room; depth: number }[]>,
  ) {
    const { random, json: { use_expansion_hack: expands } } = this;
    const isRigid = projectionOf(piece.element) === 'rigid';
    const { box } = piece;
    let inside: Room | null = null;
    search: for (const jigsaw of this.jigsawsOf(piece.element, piece.corner, piece.rotation)) {
      const front = STEPS[jigsaw.front];
      const next = plus(jigsaw.at, front);
      const height = jigsaw.at[1] - box[1];
      let surface: number | null = null;
      const id = this.aliases.get(jigsaw.pool) ?? jigsaw.pool;
      const pool = this.library.pools.get(id);
      if (!pool && id !== EMPTY_POOL) continue;
      if (pool && pool.elements.length === 0) continue;
      const fallback = pool?.fallback ?? EMPTY_POOL;
      if (fallback !== EMPTY_POOL && !this.library.pools.get(fallback)?.elements.length) continue;
      const room = isInside(next, box) ? (inside ??= { within: box, taken: [] }) : around;
      const options = [...(depth === maxDepth ? [] : shuffled(this.elementsIn(id), random)), ...shuffled(this.elementsIn(fallback), random)];
      for (const element of options) {
        if (isEmptyElement(element)) break;
        const isOtherRigid = projectionOf(element) === 'rigid';
        for (const rotation of shuffled(ROTATIONS, random)) {
          const others = this.jigsawsOf(element, [0, 0, 0], rotation);
          const bounds = this.boundsOf(element, [0, 0, 0], rotation);
          let extra = 0;
          if (expands === true && bounds[4] - bounds[1] + 1 <= 16) {
            for (const other of others) {
              if (!isInside(plus(other.at, STEPS[other.front]), bounds)) continue;
              const inner = this.aliases.get(other.pool) ?? other.pool;
              extra = Math.max(extra, this.heightOf(inner), this.heightOf(this.library.pools.get(inner)?.fallback ?? EMPTY_POOL));
            }
          }
          for (const other of others) {
            if (!canMeet(jigsaw, other)) continue;
            const corner = minus(next, other.at);
            const placed = moved(bounds, corner);
            const rise = height - other.at[1] + front[1];
            let y: number;
            if (isRigid && isOtherRigid) y = box[1] + rise;
            else {
              surface ??= this.surfaceAt(jigsaw.at[0], jigsaw.at[2]);
              y = surface - other.at[1];
            }
            const shift: Position = [0, y - placed[1], 0];
            const target = moved(placed, shift);
            if (extra > 0) target[4] = Math.max(target[4], target[1] + Math.max(extra + 1, target[4] - target[1]));
            if (!fits(target, room)) continue;
            room.taken.push(target);
            const added: Joined = {
              element, rotation, box: target, corner: plus(corner, shift), groundDelta: isOtherRigid ? piece.groundDelta - rise : 1,
            };
            joined.push(added);
            if (depth + 1 <= maxDepth) {
              const queue = waiting.get(jigsaw.placementPriority) ?? [];
              queue.push({ piece: added, room, depth: depth + 1 });
              waiting.set(jigsaw.placementPriority, queue);
            }
            continue search;
          }
        }
      }
    }
  }

  private surfaceAt(x: number, z: number): number {
    const key = `${x} ${z}`;
    let height = this.heights.get(key);
    if (height === undefined) this.heights.set(key, (height = this.ground.heightAt(x, z, true)));
    return height;
  }

  /** The elements of a pool, each as often as it weighs. */
  private elementsIn(id: string): JsonObject[] {
    let list = this.unrolled.get(id);
    if (!list) {
      list = (this.library.pools.get(id)?.elements ?? []).flatMap(({ element, weight }) => Array.from({ length: weight }, () => element));
      this.unrolled.set(id, list);
    }
    return list;
  }

  private heightOf(pool: string): number {
    let height = this.maxHeights.get(pool);
    if (height === undefined) {
      height = Math.max(0, ...(this.library.pools.get(pool)?.elements ?? []).filter(({ element }) => !isEmptyElement(element))
        .map(({ element }) => { const box = this.boundsOf(element, [0, 0, 0], 0); return box[4] - box[1] + 1; }));
      this.maxHeights.set(pool, height);
    }
    return height;
  }

  private jigsawsOf(element: JsonObject, corner: Position, rotation: Rotation): Jigsaw[] {
    if (Array.isArray(element.elements)) return this.jigsawsOf(asObject(element.elements[0]), corner, rotation);
    if (typeof element.location !== 'string') {
      return [{
        at: corner, front: 'down', top: 'south', name: FEATURE_NAME, target: EMPTY_POOL, pool: EMPTY_POOL, isRollable: true, selectionPriority: 0, placementPriority: 0,
      }];
    }
    const { jigsaws = [] } = this.library.templates.get(withNamespace(element.location)) ?? {};
    return shuffled(jigsaws, this.random).map(jigsaw => ({
      ...jigsaw, at: plus(rotate(jigsaw.at, rotation), corner), front: turnSide(jigsaw.front, rotation), top: turnSide(jigsaw.top, rotation),
    })).sort((a, b) => b.selectionPriority - a.selectionPriority);
  }

  private boundsOf(element: JsonObject, corner: Position, rotation: Rotation): Box {
    if (Array.isArray(element.elements)) {
      return element.elements.map(child => this.boundsOf(asObject(child), corner, rotation)).reduce((a, b) => a.map((value, i) => (i < 3 ? Math.min : Math.max)(value, b[i])) as Box);
    }
    const [width, height, depth] = typeof element.location === 'string' ? this.library.templates.get(withNamespace(element.location))?.size ?? [1, 1, 1] : [1, 1, 1];
    return moved(boxAround([0, 0, 0], rotate([width - 1, height - 1, depth - 1], rotation)), corner);
  }
}

const projectionOf = (element: JsonObject): Projection => (element.projection === 'terrain_matching' ? 'terrain_matching' : 'rigid');

const canMeet = (a: Jigsaw, b: Jigsaw) => a.front === OPPOSITE[b.front] && (a.isRollable || a.top === b.top)
  // Trees and the like have two names since 26.3.
  && (a.target === b.name || (b.name === FEATURE_NAME && a.target === 'minecraft:down'));

function assemblePools(library: Library, ground: Ground, start: StructureStart, origin: Position): Assembled {
  const joined = new PoolAssembler(library, ground, start, origin).run(start);
  const pieces: Piece[] = [];
  for (const { element: whole, corner, rotation } of joined) {
    const followsGround = projectionOf(whole) === 'terrain_matching';
    const visit = (element: JsonObject) => {
      if (Array.isArray(element.elements)) element.elements.map(asObject).forEach(visit);
      const { location, processors, element_type: type } = element;
      if (typeof location !== 'string') return;
      pieces.push({
        template: withNamespace(location), corner, rotation, followsGround,
        clears: withoutNamespace(type) === 'single_pool_element',
        processors: typeof processors === 'string' ? library.processors.get(withNamespace(processors)) : listProcessors(processors),
      });
    };
    visit(whole);
  }
  return { pieces, boxes: joined.map(({ box }) => box) };
}

// ---- structures with rules of their own ---------------------------------------------------------------------------

const pick = <T>(random: JavaRandom, items: readonly T[]) => items[random.nextInt(items.length)];
const between = (random: JavaRandom, low: number, high: number) => random.nextInt(high - low + 1) + low;
const numbered = (name: string, numbers: number[]) => numbers.map(n => `${name}_${n}`);
const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

const PARTS = ['full', 'fronthalf', 'backhalf'];
const poses = (names: string[], ending = '') => names.flatMap(name => PARTS.map(part => `${name}_${part}${ending}`));
const BEACHED_WRECKS = ['with_mast', ...poses(['sideways', 'rightsideup']), 'with_mast_degraded', ...poses(['rightsideup'], '_degraded')];
const SUNKEN_WRECKS = ['with_mast', ...poses(['upsidedown', 'sideways', 'rightsideup']), 'with_mast_degraded', ...poses(['upsidedown', 'sideways', 'rightsideup'], '_degraded')];

type Assembler = (library: Library, ground: Ground, start: StructureStart, origin: Position) => Assembled;

/** Boxes of pieces as Minecraft plans them, which is before some are moved to the ground. */
function boxesOf(library: Library, pieces: Piece[]): Box[] {
  return pieces.map(piece => {
    const [width, height, depth] = library.templates.get(piece.template)?.size ?? [1, 1, 1];
    return boxAround(placeIn(piece, [0, 0, 0]), placeIn(piece, [width - 1, height - 1, depth - 1]));
  });
}

/** Where a block of a template ends up. */
export function placeIn({ corner, rotation, isMirrored, pivot = [0, 0] }: Piece, [x, y, z]: Position): Position {
  return plus(rotate([isMirrored ? -x : x, y, z], rotation, pivot[0], pivot[1]), corner);
}

function igloo(library: Library, ground: Ground, { random }: StructureStart, [x, , z]: Position): Assembled {
  const rotation = random.nextInt(4) as Rotation;
  const pieces: Piece[] = [];
  const add = (name: string, pivot: [number, number], offset: Position, down: number) =>
    pieces.push({ template: `minecraft:igloo/${name}`, corner: plus([x, 90 - down, z], offset), rotation, pivot });
  if (random.nextDouble() < 0.5) {
    const depth = random.nextInt(8) + 4;
    add('bottom', [3, 7], [0, -3, -2], depth * 3);
    for (let i = 0; i < depth - 1; i += 1) add('middle', [1, 1], [2, -3, 4], i * 3);
  }
  add('top', [3, 5], [0, 0, 0], 0);
  const boxes = boxesOf(library, pieces);
  // All of it stands where the entrance is on the ground.
  const door = placeIn(pieces[pieces.length - 1], [3, 0, 0]);
  const shift = ground.heightAt(door[0], door[2], true) - 91;
  pieces.forEach(piece => { piece.corner = plus(piece.corner, [0, shift, 0]); });
  return { pieces, boxes };
}

function shipwreck(library: Library, ground: Ground, { random, json }: StructureStart, [x, , z]: Position): Assembled {
  const rotation = random.nextInt(4) as Rotation;
  const isBeached = json.is_beached === true;
  const piece: Piece = { template: `minecraft:shipwreck/${pick(random, isBeached ? BEACHED_WRECKS : SUNKEN_WRECKS)}`, corner: [x, 90, z], rotation, pivot: [4, 15] };
  const boxes = boxesOf(library, [piece]);
  const [width, height, depth] = library.templates.get(piece.template)?.size ?? [1, 1, 1];
  let lowest = Infinity;
  let sum = 0;
  for (let dz = 0; dz < depth; dz += 1) {
    for (let dx = 0; dx < width; dx += 1) {
      const y = ground.roughHeightAt(x + dx, z + dz, isBeached);
      lowest = Math.min(lowest, y);
      sum += y;
    }
  }
  piece.corner[1] = isBeached ? lowest - Math.floor(height / 2) - random.nextInt(3) : Math.trunc(sum / (width * depth));
  return { pieces: [piece], boxes };
}

function oceanRuin(library: Library, ground: Ground, { random, json }: StructureStart, [x, , z]: Position): Assembled {
  const isWarm = json.biome_temp === 'warm';
  const pieces: Piece[] = [];
  const add = (corner: Position, rotation: Rotation, isLarge: boolean, integrity: number) => {
    const name = (text: string) => `minecraft:underwater_ruin/${isLarge ? 'big_' : ''}${text}`;
    if (isWarm) {
      pieces.push({ template: name(pick(random, numbered('warm', isLarge ? [4, 5, 6, 7] : upTo(8)))), corner: [...corner], rotation, integrity });
      return;
    }
    const number = pick(random, isLarge ? [1, 2, 3, 8] : upTo(8));
    for (const [kind, share] of [['brick', integrity], ['cracked', 0.7], ['mossy', 0.5]] as const) {
      pieces.push({ template: name(`${kind}_${number}`), corner: [...corner], rotation, integrity: share });
    }
  };
  const rotation = random.nextInt(4) as Rotation;
  const isLarge = random.nextFloat() <= Math.fround(numberOr(json.large_probability, 0));
  add([x, 90, z], rotation, isLarge, isLarge ? 0.9 : 0.8);
  if (isLarge && random.nextFloat() <= Math.fround(numberOr(json.cluster_probability, 0))) {
    const far = plus(rotate([15, 0, 15], rotation), [x, 90, z]);
    const middle = boxAround([x, 90, z], far);
    const [x0, , z0] = middle;
    const offsets: [number, number, number, number, number, number][] = [
      [-16, 1, 8, 16, 1, 7], [-16, 1, 8, 0, 1, 7], [-16, 1, 8, -16, 4, 8], [0, 1, 7, 16, 1, 7],
      [0, 1, 7, -16, 4, 6], [16, 1, 7, 16, 3, 8], [16, 1, 7, 0, 1, 7], [16, 1, 7, -16, 4, 8],
    ];
    const places = offsets.map(([ax, lowX, highX, az, lowZ, highZ]): Position => {
      const px = x0 + ax + between(random, lowX, highX);
      return [px, 90, z0 + az + between(random, lowZ, highZ)];
    });
    const count = between(random, 4, 8);
    for (let i = 0; i < count && places.length > 0; i += 1) {
      const [place] = places.splice(random.nextInt(places.length), 1);
      const turned = random.nextInt(4) as Rotation;
      if (!overlaps(boxAround(place, plus(rotate([5, 0, 6], turned), place)), middle)) add(place, turned, false, 0.8);
    }
  }
  const boxes = boxesOf(library, pieces);
  for (const [i, piece] of pieces.entries()) {
    const [cx, , cz] = piece.corner;
    const y = ground.heightAt(cx, cz, false);
    const [bx0, , bz0, bx1, , bz1] = boxes[i];
    let lowest = 512;
    let lower = 0;
    for (let pz = bz0; pz <= bz1; pz += 1) {
      for (let px = bx0; px <= bx1; px += 1) {
        const under = Math.min(y - 1, ground.roughHeightAt(px, pz, false) - 1);
        lowest = Math.min(lowest, under);
        if (under < y - 3) lower += 1;
      }
    }
    piece.corner[1] = y - 1 - lowest > 2 && lower > bx1 - bx0 - 2 ? lowest + 1 : y;
  }
  return { pieces, boxes };
}

function ruinedPortal(library: Library, _ground: Ground, { first }: StructureStart): Assembled {
  const { template, corner, rotation, isMirrored } = first!;
  const [width, , depth] = library.templates.get(template!)?.size ?? [1, 1, 1];
  const pieces: Piece[] = [{ template: template!, corner, rotation, isMirrored, pivot: [width >> 1, depth >> 1] }];
  return { pieces, boxes: boxesOf(library, pieces) };
}

function netherFossil(library: Library, _ground: Ground, { random, at }: StructureStart): Assembled {
  const rotation = random.nextInt(4) as Rotation;
  const pieces: Piece[] = [{ template: `minecraft:nether_fossils/${pick(random, numbered('fossil', upTo(14)))}`, corner: at, rotation }];
  return { pieces, boxes: boxesOf(library, pieces) };
}

// End cities grow from towers, bridges and houses, each of which may fail to find room.

interface CityPiece extends Piece {
  box: Box;
  /** Pieces of one part have the same. */
  part: number;
}

const TOWER_BRIDGES: [Rotation, Position][] = [[0, [1, -1, 0]], [1, [6, -1, 1]], [3, [0, -1, 5]], [2, [5, -1, 6]]];
const WIDE_TOWER_BRIDGES: [Rotation, Position][] = [[0, [4, -1, 0]], [1, [12, -1, 4]], [3, [0, -1, 8]], [2, [8, -1, 12]]];
const MAX_CITY_DEPTH = 8;

function endCity(library: Library, _ground: Ground, { random, first }: StructureStart): Assembled {
  const { rotation: whole, corner: at } = first!;
  let parts = 0;
  let hasShip = false;
  type Grow = (depth: number, parent: CityPiece, offset: Position, into: CityPiece[]) => boolean;

  const make = (name: string, corner: Position, rotation: Rotation, clears: boolean): CityPiece => {
    const piece: Piece = { template: `minecraft:end_city/${name}`, corner, rotation, clears };
    return { ...piece, box: boxesOf(library, [piece])[0], part: 0 };
  };
  const add = (into: CityPiece[], to: CityPiece, offset: Position, name: string, rotation: Rotation, clears: boolean) => {
    const piece = make(name, plus(to.corner, rotate(offset, to.rotation)), rotation, clears);
    into.push(piece);
    return piece;
  };
  const turned = (a: Rotation, b: Rotation) => ((a + b) % 4) as Rotation;
  const pieces: CityPiece[] = [];
  const grow = (what: Grow, depth: number, parent: CityPiece, offset: Position, into: CityPiece[]): boolean => {
    if (depth > MAX_CITY_DEPTH) return false;
    const list: CityPiece[] = [];
    if (!what(depth, parent, offset, list)) return false;
    // Minecraft draws a number for it.
    random.nextInt(2);
    const part = (parts += 1);
    for (const piece of list) {
      piece.part = part;
      const hit = into.find(other => overlaps(other.box, piece.box));
      if (hit && hit.part !== parent.part) return false;
    }
    into.push(...list);
    return true;
  };
  const isLucky = () => random.nextInt(2) !== 0;

  const house: Grow = (depth, parent, offset, into) => {
    const { rotation } = parent;
    let piece = add(into, parent, offset, 'base_floor', rotation, true);
    const floors = random.nextInt(3);
    if (floors === 0) add(into, piece, [-1, 4, -1], 'base_roof', rotation, true);
    else {
      piece = add(into, piece, [-1, 0, -1], 'second_floor_2', rotation, false);
      if (floors === 2) piece = add(into, piece, [-1, 4, -1], 'third_floor_2', rotation, false);
      piece = add(into, piece, [-1, 8, -1], floors === 1 ? 'second_roof' : 'third_roof', rotation, floors === 2);
      grow(tower, depth + 1, piece, [0, 0, 0], into);
    }
    return true;
  };
  const bridges = (depth: number, from: CityPiece, ends: typeof TOWER_BRIDGES, into: CityPiece[]) => {
    for (const [turn, offset] of ends) {
      if (isLucky()) grow(bridge, depth + 1, add(into, from, offset, 'bridge_end', turned(from.rotation, turn), true), [0, 0, 0], into);
    }
  };
  const tower: Grow = (depth, parent, _offset, into) => {
    const { rotation } = parent;
    const dx = 3 + random.nextInt(2);
    let piece = add(into, parent, [dx, -3, 3 + random.nextInt(2)], 'tower_base', rotation, true);
    piece = add(into, piece, [0, 7, 0], 'tower_piece', rotation, true);
    let landing = random.nextInt(3) === 0 ? piece : null;
    const count = 1 + random.nextInt(3);
    for (let i = 0; i < count; i += 1) {
      piece = add(into, piece, [0, 4, 0], 'tower_piece', rotation, true);
      if (i < count - 1 && isLucky()) landing = piece;
    }
    if (landing) bridges(depth, landing, TOWER_BRIDGES, into);
    else if (depth !== 7) return grow(wideTower, depth + 1, piece, [0, 0, 0], into);
    add(into, piece, [-1, 4, -1], 'tower_top', rotation, true);
    return true;
  };
  const bridge: Grow = (depth, parent, _offset, into) => {
    const { rotation } = parent;
    const count = random.nextInt(4) + 1;
    let piece = add(into, parent, [0, 0, -4], 'bridge_piece', rotation, true);
    piece.part = -1;
    let y = 0;
    for (let i = 0; i < count; i += 1) {
      if (isLucky()) {
        piece = add(into, piece, [0, y, -4], 'bridge_piece', rotation, true);
        y = 0;
      } else {
        piece = isLucky() ? add(into, piece, [0, y, -4], 'bridge_steep_stairs', rotation, true) : add(into, piece, [0, y, -8], 'bridge_gentle_stairs', rotation, true);
        y = 4;
      }
    }
    if (!hasShip && random.nextInt(10 - depth) === 0) {
      const dx = -8 + random.nextInt(8);
      add(into, piece, [dx, y, -70 + random.nextInt(10)], 'ship', rotation, true);
      hasShip = true;
    } else if (!grow(house, depth + 1, piece, [-3, y + 1, -11], into)) return false;
    piece = add(into, piece, [4, y, 0], 'bridge_end', turned(rotation, 2), true);
    piece.part = -1;
    return true;
  };
  const wideTower: Grow = (depth, parent, _offset, into) => {
    const { rotation } = parent;
    let piece = add(into, parent, [-3, 4, -3], 'fat_tower_base', rotation, true);
    piece = add(into, piece, [0, 4, 0], 'fat_tower_middle', rotation, true);
    for (let i = 0; i < 2 && random.nextInt(3) !== 0; i += 1) {
      piece = add(into, piece, [0, 8, 0], 'fat_tower_middle', rotation, true);
      bridges(depth, piece, WIDE_TOWER_BRIDGES, into);
    }
    add(into, piece, [-2, 8, -2], 'fat_tower_top', rotation, true);
    return true;
  };

  let piece = make('base_floor', at, whole, true);
  pieces.push(piece);
  piece = add(pieces, piece, [-1, 0, -1], 'second_floor_1', whole, false);
  piece = add(pieces, piece, [-1, 4, -1], 'third_floor_1', whole, false);
  piece = add(pieces, piece, [-1, 8, -1], 'third_roof', whole, true);
  grow(tower, 1, piece, [0, 0, 0], pieces);
  return { pieces, boxes: pieces.map(({ box }) => box) };
}

const OWN: Record<string, { folder: string; assemble: Assembler }> = {
  igloo: { folder: 'igloo', assemble: igloo },
  shipwreck: { folder: 'shipwreck', assemble: shipwreck },
  ocean_ruin: { folder: 'underwater_ruin', assemble: oceanRuin },
  ruined_portal: { folder: 'ruined_portal', assemble: ruinedPortal },
  nether_fossil: { folder: 'nether_fossils', assemble: netherFossil },
  end_city: { folder: 'end_city', assemble: endCity },
};
/** Which templates each of them may use. */
const NAMES: Record<string, string[]> = {
  igloo: ['top', 'middle', 'bottom'],
  shipwreck: [...new Set([...BEACHED_WRECKS, ...SUNKEN_WRECKS])],
  ocean_ruin: ['warm', 'brick', 'cracked', 'mossy'].flatMap(kind => [...numbered(kind, upTo(8)), ...numbered(`big_${kind}`, kind === 'warm' ? [4, 5, 6, 7] : [1, 2, 3, 8])]),
  ruined_portal: [...numbered('portal', upTo(10)), ...numbered('giant_portal', upTo(3))],
  nether_fossil: numbered('fossil', upTo(14)),
  end_city: ['base_floor', 'base_roof', 'second_floor_1', 'second_floor_2', 'second_roof', 'third_floor_1', 'third_floor_2', 'third_roof', 'tower_base', 'tower_piece',
    'tower_top', 'bridge_end', 'bridge_piece', 'bridge_steep_stairs', 'bridge_gentle_stairs', 'fat_tower_base', 'fat_tower_middle', 'fat_tower_top', 'ship'],
};

/** Whether a kind of structure can be put together from templates. */
export const isAssembled = (type: string) => type === 'jigsaw' || type in OWN;

/** Reads the files that a kind of structure may need. */
export async function prepare(library: Library, type: string, json: JsonObject): Promise<void> {
  if (type === 'jigsaw') await library.everythingFor(json);
  else if (type in OWN) await Promise.all(NAMES[type].map(name => library.template(`minecraft:${OWN[type].folder}/${name}`)));
}

/** Puts a structure together, after `prepare`. */
export function assemble(library: Library, ground: Ground, start: StructureStart, chunkX: number, chunkZ: number): Assembled {
  const origin: Position = [chunkX * 16, start.first?.startY ?? 0, chunkZ * 16];
  return start.type === 'jigsaw' ? assemblePools(library, ground, start, origin) : OWN[start.type].assemble(library, ground, start, origin);
}
