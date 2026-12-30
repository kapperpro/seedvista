/** Finds where Minecraft starts structures, without making them. */
import { BiomeSampler, listBiomes } from './biomes.ts';
import { list } from './checks.ts';
import type { Generator } from './generator.ts';
import { JavaRandom } from './javaRandom.ts';
import { mineshaftPieces, type Box } from './mineshaft.ts';
import { elementsOf, MONUMENT_TAG, portalNames, type Position, type StructureData, type Template } from './structureData.ts';
import { SurfaceFinder, VOID } from './SurfaceFinder.ts';
import { asObject, withNamespace, withoutNamespace, type DimensionConfig, type Json, type JsonObject } from './types.ts';

export interface FoundStructure {
  id: string;
  /** The structure set it belongs to. */
  set: string;
  chunkX: number;
  chunkZ: number;
  /** Where Minecraft looks up its biome, which is somewhere in it. */
  at: Position;
}

/** Turns around the Y axis, a quarter clockwise each. */
export type Rotation = 0 | 1 | 2 | 3;

export function rotate([x, y, z]: Position, rotation: Rotation, pivotX = 0, pivotZ = 0): Position {
  switch (rotation) {
    case 0: return [x, y, z];
    case 1: return [pivotX + pivotZ - z, y, pivotZ - pivotX + x];
    case 2: return [2 * pivotX - x, y, 2 * pivotZ - z];
    case 3: return [pivotX - pivotZ + z, y, pivotX + pivotZ - x];
  }
}

export function boxAround(a: Position, b: Position): Box {
  return [0, 1, 2, 3, 4, 5].map(i => (i < 3 ? Math.min : Math.max)(a[i % 3], b[i % 3])) as Box;
}

const spread = (random: JavaRandom, min: number, max: number) => random.nextInt(max - min + 1) + min;
const spreadIfAny = (random: JavaRandom, min: number, max: number) => (min >= max ? min : spread(random, min, max));
const numberOr = (value: Json, other: number) => (typeof value === 'number' ? value : other);

export function pickWeighted<T extends { weight: number }>(random: JavaRandom, items: T[]): T {
  let left = random.nextInt(items.reduce((sum, { weight }) => sum + weight, 0));
  return items.find(({ weight }) => { left -= weight; return left < 0; })!;
}

/** How a structure begins, for building it. */
export interface StructureStart {
  type: string;
  json: JsonObject;
  /** In the state Minecraft goes on building with. */
  random: JavaRandom;
  at: Position;
  first?: FirstPiece;
}

/** The first piece, where that is already known from looking for the structure. */
export interface FirstPiece {
  /** For structures made of pools. */
  element?: JsonObject;
  /** For structures made of a single template. */
  template?: string;
  corner: Position;
  rotation: Rotation;
  isMirrored?: boolean;
  /** Y that structures made of pools are laid out from. */
  startY?: number;
  /** All pieces of mineshafts. */
  boxes?: Box[];
}

const STRUCTURES = new Set(`buried_treasure desert_pyramid end_city fortress igloo jigsaw jungle_temple mineshaft nether_fossil ocean_monument
  ocean_ruin ruined_portal shipwreck stronghold swamp_hut woodland_mansion`.split(/\s+/));
const POOL_ELEMENTS = new Set(['single_pool_element', 'legacy_single_pool_element', 'list_pool_element', 'feature_pool_element', 'empty_pool_element']);
const HEIGHTS = new Set(['', 'constant', 'uniform', 'biased_to_bottom', 'very_biased_to_bottom', 'trapezoid', 'weighted_list']);
const REDUCTIONS = new Set(['', 'default', 'legacy_type_1', 'legacy_type_2', 'legacy_type_3']);
/** How far Minecraft moves a structure of a ring to better biomes. */
const RING_SEARCH = 112;

interface Entry {
  id: string;
  weight: number;
  json: JsonObject;
  type: string;
  /** Per biome of the dimension, whether it can be there. */
  fits: boolean[];
  /** Whether it can be in this dimension, and its places can be computed. */
  canBeFound: boolean;
}

interface Placement {
  json: JsonObject;
  kind: 'random_spread' | 'concentric_rings';
  salt: bigint;
  frequency: number;
  /** For rings: where each structure would be, and where it is once that was looked up. */
  rings?: { chunkX: number; chunkZ: number; random: JavaRandom; found: [number, number] | null }[];
}

interface StructureSet {
  id: string;
  placement: Placement;
  entries: Entry[];
}

/** Finds the structures of one dimension. */
/** A structure set of this dimension. */
export interface StructureSource {
  id: string;
  /** Structures of the set that can be in this dimension and be found. */
  kinds: string[];
  /** Typical distance between two places it may put a structure, in chunks. */
  spacing: number;
}

/** Strongholds come in rings around the middle of the world, about this far apart. */
const RING_SPACING = 128;

export class StructureFinder {
  /** What cannot be found, or not reliably. */
  readonly warnings: string[] = [];
  private readonly sets: StructureSet[] = [];
  private readonly config: DimensionConfig;
  private readonly data: StructureData;
  private readonly seed: bigint;
  private readonly surface: SurfaceFinder;
  private readonly sampler: BiomeSampler;
  private readonly biomes: string[];
  private readonly placements = new Map<string, Placement | null>();
  private readonly random = new JavaRandom();
  private readonly chunkFactors: [bigint, bigint];
  private first?: FirstPiece;
  /** Which of the ruined portals was picked last. */
  private portal = 0;

  constructor(config: DimensionConfig, generator: Generator, data: StructureData, seed: bigint) {
    this.config = config;
    this.data = data;
    this.seed = seed;
    const { minY, height } = config;
    const { cellWidth, cellHeight, randomState } = generator;
    // Structures of the nether count from its roof, which the map leaves out.
    this.surface = config.hasCeiling
      ? new SurfaceFinder(randomState.router.finalDensity, { minY, height, cellWidth, cellHeight, hasCeiling: false })
      : generator.surface;
    this.sampler = new BiomeSampler(config.biomeSource, randomState);
    this.biomes = listBiomes(config.biomeSource);
    this.random.seedWith(seed);
    this.chunkFactors = [this.random.nextLong(), this.random.nextLong()];
    this.prepare();
  }

  /** Sets with structures that can be in this dimension and be found. */
  get sources(): StructureSource[] {
    return this.sets.map(({ id, entries, placement: { kind, json, frequency } }) => ({
      id,
      kinds: [...new Set(entries.filter(({ canBeFound }) => canBeFound).map(entry => entry.id))],
      spacing: kind === 'concentric_rings' ? RING_SPACING : Math.max(1, Math.round(numberOr(json.spacing, 1) / Math.sqrt(Math.max(0.0001, frequency)))),
    })).filter(({ kinds }) => kinds.length > 0);
  }

  /** Ids of the structures that can be in this dimension and be found. */
  get kinds(): string[] {
    return [...new Set(this.sources.flatMap(({ kinds }) => kinds))];
  }

  /** All structures that start in a range of chunks, whose ends are inclusive. */
  find(minX: number, minZ: number, maxX: number, maxZ: number, setIds?: Set<string>): FoundStructure[] {
    return this.sets.filter(({ id }) => setIds?.has(id) ?? true).flatMap(set =>
      this.candidates(set.placement, minX, minZ, maxX, maxZ).flatMap(([x, z]) => {
        if (x < minX || x > maxX || z < minZ || z > maxZ || !this.isAllowed(set.placement, x, z)) return [];
        const found = this.choose(set, x, z);
        return found ? [found] : [];
      }));
  }

  /** How a structure that was found begins. */
  begin({ id, chunkX, chunkZ }: Pick<FoundStructure, 'id' | 'chunkX' | 'chunkZ'>): StructureStart | null {
    const json = this.data.structures[id];
    if (!json) return null;
    const type = withoutNamespace(json.type);
    this.first = undefined;
    const at = this.locate(type, json, chunkX, chunkZ);
    return at && { type, json, random: this.random, at, first: this.first };
  }

  private prepare() {
    const unknown = { placement: new Set<string>(), type: new Set<string>(), pool: new Set<string>(), tag: new Set<string>(), start: new Set<string>() };
    const uncertain = new Set<string>();
    const missing = new Set<string>();
    if (this.data.broken.length > 0) this.warnings.push(`Structures leave out files that could not be read: ${list(this.data.broken)}`);

    for (const [id, set] of Object.entries(this.data.sets)) {
      const entries: Entry[] = [];
      let isKnown = true;
      for (const entry of Array.isArray(set.structures) ? set.structures.map(asObject) : []) {
        const structureId = typeof entry.structure === 'string' ? withNamespace(entry.structure) : id;
        const json = typeof entry.structure === 'string' ? this.data.structures[structureId] : asObject(entry.structure);
        if (!json) {
          missing.add(structureId);
          continue;
        }
        const fits = this.biomesIn(json.biomes, unknown.tag);
        const type = withoutNamespace(json.type);
        const isHere = fits.includes(true);
        const problem = !isHere ? null : !STRUCTURES.has(type) ? [unknown.type, structureId] as const : type === 'jigsaw' ? this.checkJigsaw(structureId, json, unknown) : null;
        if (problem) {
          problem[0].add(problem[1]);
          isKnown = false;
        }
        entries.push({ id: structureId, weight: Math.max(0, numberOr(entry.weight, 1)), json, type, fits, canBeFound: isHere && !problem });
      }
      if (!entries.some(({ fits }) => fits.includes(true))) continue;
      const placement = this.placementOf(id);
      if (!placement) {
        unknown.placement.add(id);
        continue;
      }
      const { other_set: other } = asObject(placement.json.exclusion_zone);
      if ((!isKnown && entries.length > 1) || (typeof other === 'string' && !this.placementOf(withNamespace(other)))) uncertain.add(id);
      this.sets.push({ id, placement, entries });
    }

    const say = (what: Iterable<string>, text: string) => { const names = list(what); if (names) this.warnings.push(`${text}: ${names}`); };
    say(unknown.type, 'These structures are placed by program code of a mod, so their positions are unknown');
    say(unknown.placement, 'These structure sets are spread by program code of a mod, so their positions are unknown');
    say(unknown.pool, 'These structures start with something unknown, so their positions are unknown');
    say(unknown.start, 'The first piece of these structures is missing or chosen by an alias, so their positions are unknown');
    say(unknown.tag, 'Structures use biome tags that no file defines, which mods or their libraries may');
    say(missing, 'Structure sets refer to structures that are missing');
    say(uncertain, 'As they depend on something unknown, these sets can show structures in wrong places');
  }

  private checkJigsaw(id: string, json: JsonObject, unknown: Record<'pool' | 'start', Set<string>>): [Set<string>, string] | null {
    const pool = this.poolOf(json);
    if (!HEIGHTS.has(withoutNamespace(asObject(json.start_height).type))) return [unknown.pool, id];
    if (!pool || (typeof json.start_pool === 'string' && JSON.stringify(json.pool_aliases ?? '').includes(`"${json.start_pool}"`))) return [unknown.start, id];
    for (const { element_type: type, location } of elementsOf(pool)) {
      if (!POOL_ELEMENTS.has(withoutNamespace(type))) return [unknown.pool, id];
      if (location !== undefined && !(typeof location === 'string' && withNamespace(location) in this.data.templates)) return [unknown.start, id];
    }
    return null;
  }

  private poolOf({ start_pool: pool }: JsonObject): JsonObject | undefined {
    return typeof pool === 'string' ? this.data.pools[withNamespace(pool)] : pool === undefined ? undefined : asObject(pool);
  }

  /** Per biome of the dimension, whether it is among those given as ids or tags. */
  private biomesIn(json: Json, unknown?: Set<string>): boolean[] {
    const ids = new Set<string>();
    const visited = new Set<string>();
    const visit = (entry: Json) => {
      if (typeof entry !== 'string') return;
      if (!entry.startsWith('#')) {
        ids.add(withNamespace(entry));
        return;
      }
      const tag = withNamespace(entry.slice(1));
      if (visited.has(tag)) return;
      visited.add(tag);
      if (tag in this.data.biomeTags) this.data.biomeTags[tag].forEach(visit);
      else unknown?.add(tag);
    };
    [json].flat().forEach(visit);
    return this.biomes.map(biome => ids.has(biome));
  }

  private placementOf(set: string): Placement | null {
    const known = this.placements.get(set);
    if (known !== undefined) return known;
    const json = asObject(asObject(this.data.sets[set]).placement);
    const kind = withoutNamespace(json.type);
    const placement: Placement | null = (kind === 'random_spread' || kind === 'concentric_rings') && REDUCTIONS.has(withoutNamespace(json.frequency_reduction_method))
      ? { json, kind, salt: BigInt(numberOr(json.salt, 0)), frequency: Math.fround(numberOr(json.frequency, 1)) }
      : null;
    this.placements.set(set, placement);
    return placement;
  }

  // Randomness of Minecraft

  private seedForChunk(x: number, z: number): JavaRandom {
    return this.random.seedWith((BigInt(x) * this.chunkFactors[0]) ^ (BigInt(z) * this.chunkFactors[1]) ^ this.seed);
  }

  private seedWithSalt(x: number, z: number, salt: bigint): JavaRandom {
    return this.random.seedWith(BigInt(x) * 341873128712n + BigInt(z) * 132897987541n + this.seed + salt);
  }

  // Which chunks a set tries

  private candidates(placement: Placement, minX: number, minZ: number, maxX: number, maxZ: number): [number, number][] {
    const { json } = placement;
    if (placement.kind === 'concentric_rings') return this.ringsNear(placement, minX, minZ, maxX, maxZ);
    const spacing = numberOr(json.spacing, 1);
    const room = spacing - numberOr(json.separation, 0);
    const isTriangular = json.spread_type === 'triangular';
    const chunks: [number, number][] = [];
    for (let regionX = Math.floor(minX / spacing); regionX <= Math.floor(maxX / spacing); regionX += 1) {
      for (let regionZ = Math.floor(minZ / spacing); regionZ <= Math.floor(maxZ / spacing); regionZ += 1) {
        if (room <= 1) {
          chunks.push([regionX * spacing, regionZ * spacing]);
          continue;
        }
        const random = this.seedWithSalt(regionX, regionZ, placement.salt);
        const offset = () => (isTriangular ? (random.nextInt(room) + random.nextInt(room)) >> 1 : random.nextInt(room));
        const x = regionX * spacing + offset();
        chunks.push([x, regionZ * spacing + offset()]);
      }
    }
    return chunks;
  }

  private ringsNear(placement: Placement, minX: number, minZ: number, maxX: number, maxZ: number): [number, number][] {
    placement.rings ??= this.layRings(placement.json);
    const reach = (RING_SEARCH >> 4) + 1;
    const fits = this.biomesIn(placement.json.preferred_biomes);
    return placement.rings.flatMap(ring => {
      if (ring.chunkX < minX - reach || ring.chunkX > maxX + reach || ring.chunkZ < minZ - reach || ring.chunkZ > maxZ + reach) return [];
      ring.found ??= this.findBiomeNear(ring.chunkX, ring.chunkZ, fits, ring.random) ?? [ring.chunkX, ring.chunkZ];
      return [ring.found];
    });
  }

  private layRings(json: JsonObject): NonNullable<Placement['rings']> {
    const distance = numberOr(json.distance, 1);
    const count = numberOr(json.count, 1);
    let inRing = numberOr(json.spread, 1);
    const random = new JavaRandom().seedWith(this.seed);
    let angle = random.nextDouble() * Math.PI * 2;
    let ring = 0;
    let placed = 0;
    return Array.from({ length: count }, (_, i) => {
      const away = 4 * distance + distance * ring * 6 + (random.nextDouble() - 0.5) * (distance * 2.5);
      const chunkX = Math.round(Math.cos(angle) * away);
      const chunkZ = Math.round(Math.sin(angle) * away);
      const own = random.fork();
      angle += (Math.PI * 2) / inRing;
      placed += 1;
      if (placed === inRing) {
        ring += 1;
        placed = 0;
        inRing = Math.min(inRing + Math.floor((2 * inRing) / (ring + 1)), count - i);
        angle += random.nextDouble() * Math.PI * 2;
      }
      return { chunkX, chunkZ, random: own, found: null };
    });
  }

  /** Picks a chunk with one of these biomes at random, or none. */
  private findBiomeNear(chunkX: number, chunkZ: number, fits: boolean[], random: JavaRandom): [number, number] | null {
    const x = chunkX * 4 + 2;
    const z = chunkZ * 4 + 2;
    const reach = RING_SEARCH >> 2;
    let result: [number, number] | null = null;
    let found = 0;
    for (let dz = -reach; dz <= reach; dz += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        if (!fits[this.sampler.at((x + dx) * 4, 0, (z + dz) * 4)]) continue;
        if (!result || random.nextInt(found + 1) === 0) result = [(x + dx) >> 2, (z + dz) >> 2];
        found += 1;
      }
    }
    return result;
  }

  /** Thins out candidates, and keeps them away from other sets. */
  private isAllowed(placement: Placement, x: number, z: number): boolean {
    const { json, frequency } = placement;
    if (frequency < 1) {
      switch (withoutNamespace(json.frequency_reduction_method)) {
        case 'legacy_type_1': {
          const random = this.random.seedWith(BigInt((x >> 4) ^ ((z >> 4) << 4)) ^ this.seed);
          random.nextInt(1);
          if (random.nextInt(Math.trunc(Math.fround(1 / frequency))) !== 0) return false;
          break;
        }
        case 'legacy_type_2': if (this.seedWithSalt(x, z, 10387320n).nextFloat() >= frequency) return false; break;
        case 'legacy_type_3': if (this.seedForChunk(x, z).nextDouble() >= frequency) return false; break;
        // Minecraft mixes up the order here.
        default: if (this.seedWithSalt(numberOr(json.salt, 0), x, BigInt(z)).nextFloat() >= frequency) return false;
      }
    }
    if (json.exclusion_zone === undefined) return true;
    const { other_set: other, chunk_count: count } = asObject(json.exclusion_zone);
    const others = this.placementOf(withNamespace(String(other)));
    const reach = numberOr(count, 1);
    return !others || !this.candidates(others, x - reach, z - reach, x + reach, z + reach).some(([otherX, otherZ]) =>
      Math.abs(otherX - x) <= reach && Math.abs(otherZ - z) <= reach && this.isAllowed(others, otherX, otherZ));
  }

  // Which structure it becomes

  private choose({ id: set, entries }: StructureSet, chunkX: number, chunkZ: number): FoundStructure | null {
    const left = [...entries];
    const attempt = ({ id, json, type, fits, canBeFound }: Entry): FoundStructure | null => {
      if (!canBeFound) return null;
      const at = this.locate(type, json, chunkX, chunkZ);
      return at && fits[this.sampler.at(...at)] ? { id, set, chunkX, chunkZ, at } : null;
    };
    if (left.length === 1) return attempt(left[0]);
    const order = new JavaRandom().seedWith((BigInt(chunkX) * this.chunkFactors[0]) ^ (BigInt(chunkZ) * this.chunkFactors[1]) ^ this.seed);
    while (left.length > 0) {
      const entry = pickWeighted(order, left);
      const found = attempt(entry);
      if (found) return found;
      left.splice(left.indexOf(entry), 1);
    }
    return null;
  }

  /** The Y above the highest block of a column. */
  heightAt(x: number, z: number, withFluid: boolean): number {
    const { minY, seaLevel, fluid } = this.config;
    const top = this.surface.sample(x, z, 1, 1)[0];
    const ground = top === VOID ? minY : top;
    return withFluid && fluid !== 'none' ? Math.max(ground, seaLevel) : ground;
  }

  /** Y above the highest block of columns of a chunk that are `step` blocks apart, or VOID: by Z, then X. */
  heightsIn(chunkX: number, chunkZ: number, step: number): Int16Array {
    return this.surface.sample(chunkX * 16, chunkZ * 16, step, 16 / step);
  }

  /** The id of a biome. */
  biomeAt(x: number, y: number, z: number): string {
    return this.biomes[this.sampler.at(x, y, z)];
  }

  /** Whether there is something at a Y of a column. */
  private column(x: number, z: number, withFluid: boolean): (y: number) => boolean {
    const { seaLevel, fluid } = this.config;
    const [run] = this.surface.sampleRuns(x, z, 1, 1, { stepY: 1, maxDepth: Infinity }).runs;
    return y => {
      if (withFluid && fluid !== 'none' && y < seaLevel) return true;
      for (let i = 0; i < run.length; i += 2) if (y < run[i] && y >= run[i + 1]) return true;
      return false;
    };
  }

  private lowestCorner(x: number, z: number, width: number, depth: number): number {
    return Math.min(...[[0, 0], [0, depth], [width, 0], [width, depth]].map(([dx, dz]) => this.heightAt(x + dx, z + dz, true) - 1));
  }

  /** Where Minecraft looks up the biome of a structure, or null if there is no place for it. */
  private locate(type: string, json: JsonObject, chunkX: number, chunkZ: number): Position | null {
    const x = chunkX * 16;
    const z = chunkZ * 16;
    const { seaLevel } = this.config;
    const random = this.seedForChunk(chunkX, chunkZ);
    const onTop = (withFluid: boolean): Position => [x + 8, this.heightAt(x + 8, z + 8, withFluid) - 1, z + 8];
    switch (type) {
      case 'buried_treasure':
      case 'ocean_ruin': return onTop(false);
      case 'shipwreck': return onTop(json.is_beached === true);
      case 'igloo':
      case 'swamp_hut': return onTop(true);
      case 'desert_pyramid': return this.lowestCorner(x, z, 21, 21) < seaLevel ? null : onTop(true);
      case 'jungle_temple': return this.lowestCorner(x, z, 12, 15) < seaLevel ? null : onTop(true);
      case 'fortress': return [x, 64, z];
      case 'stronghold': return [x, 0, z];
      case 'end_city':
      case 'woodland_mansion': {
        const rotation = random.nextInt(4) as Rotation;
        const y = this.lowestCorner(x + 7, z + 7, rotation === 1 || rotation === 2 ? -5 : 5, rotation >= 2 ? -5 : 5);
        this.first = { corner: [x + 7, y, z + 7], rotation };
        return y < 60 ? null : [x + 7, y, z + 7];
      }
      case 'ocean_monument': {
        const fits = this.biomesIn(`#${MONUMENT_TAG}`);
        const range = (middle: number) => Array.from({ length: ((middle + 29) >> 2) - ((middle - 29) >> 2) + 1 }, (_, i) => (((middle - 29) >> 2) + i) * 4);
        for (const bz of range(z + 9)) for (const bx of range(x + 9)) for (const by of range(seaLevel)) if (!fits[this.sampler.at(bx, by, bz)]) return null;
        return onTop(false);
      }
      case 'nether_fossil': return this.locateFossil(random, json, x, z);
      case 'mineshaft': return this.locateMineshaft(random, json, x, z);
      case 'ruined_portal': return this.locatePortal(random, json, x, z);
      case 'jigsaw': return this.locateJigsaw(random, json, x, z);
      default: return null;
    }
  }

  private locateFossil(random: JavaRandom, { height }: JsonObject, chunkX: number, chunkZ: number): Position | null {
    const x = chunkX + random.nextInt(16);
    const z = chunkZ + random.nextInt(16);
    let y = this.pickHeight(random, height);
    const isFilled = this.column(x, z, true);
    while (y > this.config.seaLevel) {
      const isAir = !isFilled(y);
      y -= 1;
      if (isAir && isFilled(y)) break;
    }
    return y > this.config.seaLevel ? [x, y, z] : null;
  }

  private locateMineshaft(random: JavaRandom, { mineshaft_type: type }: JsonObject, x: number, z: number): Position {
    const { seaLevel, minY } = this.config;
    random.nextDouble();
    const boxes = mineshaftPieces(random, x + 2, z + 2);
    const [x0, y0, z0, x1, y1, z1] = boxes.reduce((all, piece) => all.map((value, i) => (i < 3 ? Math.min : Math.max)(value, piece[i])) as Box);
    const middle = (from: number, to: number) => from + ((to - from + 1) >> 1);
    let shift: number;
    if (type === 'mesa') {
      const height = this.heightAt(middle(x0, x1), middle(z0, z1), true);
      shift = (height <= seaLevel ? seaLevel : spread(random, seaLevel, height)) - middle(y0, y1);
    } else {
      const highest = seaLevel - 10;
      let top = y1 - y0 + 1 + minY + 1;
      if (top < highest) top += random.nextInt(highest - top);
      shift = top - y1;
    }
    this.first = { corner: [x, 50 + shift, z], rotation: 0, boxes: boxes.map(box => box.map((value, i) => (i % 3 === 1 ? value + shift : value)) as Box) };
    return [x + 8, 50 + shift, z];
  }

  private locatePortal(random: JavaRandom, { setups: json }: JsonObject, x: number, z: number): Position | null {
    const setups = Array.isArray(json) ? json.map(asObject) : [];
    const total = setups.reduce((sum, { weight }) => sum + numberOr(weight, 1), 0);
    let setup = setups[0];
    if (setups.length > 1) {
      let left = random.nextFloat();
      setup = setups.find(({ weight }) => { left = Math.fround(left - Math.fround(numberOr(weight, 1) / total)); return left < 0; }) ?? setup;
    }
    if (!setup) return null;
    const chance = numberOr(setup.air_pocket_probability, 0);
    const hasPocket = chance > 0 && (chance >= 1 || random.nextFloat() < Math.fround(chance));
    const names = random.nextFloat() < Math.fround(0.05) ? portalNames.giant : portalNames.usual;
    this.portal = random.nextInt(names.length);
    const template = this.data.templates[names[this.portal]];
    if (!template) return null;
    const [width, height, depth] = template.size;
    const rotation = random.nextInt(4) as Rotation;
    const isMirrored = random.nextFloat() >= 0.5;
    const place = (corner: Position) => rotate([isMirrored ? -corner[0] : corner[0], corner[1], corner[2]], rotation, width >> 1, depth >> 1);
    const [x0, , z0, x1, , z1] = boxAround(place([0, 0, 0]), place([width - 1, height - 1, depth - 1])).map((value, i) => value + (i % 3 === 0 ? x : i % 3 === 2 ? z : 0));

    const { placement } = setup;
    const withFluid = placement !== 'on_ocean_floor';
    const surface = this.heightAt(x0 + ((x1 - x0 + 1) >> 1), z0 + ((z1 - z0 + 1) >> 1), withFluid) - 1;
    const lowest = this.config.minY + 15;
    const within = (min: number, max: number) => (min < max ? spread(random, min, max) : max);
    let y = surface;
    if (placement === 'in_nether') y = hasPocket ? spread(random, 32, 100) : random.nextFloat() < 0.5 ? spread(random, 27, 29) : spread(random, 29, 100);
    else if (placement === 'in_mountain') y = within(70, surface - height);
    else if (placement === 'underground') y = within(lowest, surface - height);
    else if (placement === 'partly_buried') y = surface - height + spread(random, 2, 8);
    const corners = [[x0, z0], [x1, z0], [x0, z1], [x1, z1]].map(([cx, cz]) => this.column(cx, cz, withFluid));
    while (y > lowest && corners.filter(isFilled => isFilled(y)).length < 3) y -= 1;
    this.first = { template: names[this.portal], corner: [x, y, z], rotation, isMirrored };
    return [x, y, z];
  }

  private locateJigsaw(random: JavaRandom, json: JsonObject, x: number, z: number): Position | null {
    const { minY, height } = this.config;
    const startY = this.pickHeight(random, json.start_height);
    const rotation = random.nextInt(4) as Rotation;
    const { elements } = this.poolOf(json) ?? {};
    if (!Array.isArray(elements) || elements.length === 0) return null;
    const element = asObject(pickWeighted(random, elements.map(entry => ({ weight: numberOr(asObject(entry).weight, 1), element: asObject(entry).element }))).element);
    if (withoutNamespace(element.element_type) === 'empty_pool_element') return null;

    let offset: Position = [0, 0, 0];
    if (typeof json.start_jigsaw_name === 'string') {
      const jigsaws = [...this.templateOf(element).jigsaws];
      for (let i = jigsaws.length; i > 1; i -= 1) {
        const j = random.nextInt(i);
        [jigsaws[i - 1], jigsaws[j]] = [jigsaws[j], jigsaws[i - 1]];
      }
      const start = jigsaws.find(({ name }) => name === withNamespace(json.start_jigsaw_name as string));
      if (!start) return null;
      offset = rotate(start.at, rotation);
    }
    const [x0, y0, z0, x1, y1, z1] = this.boundsOf(element, rotation);
    const middle = (from: number, to: number) => Math.trunc((from + to) / 2);
    const centreX = middle(x - offset[0] + x0, x - offset[0] + x1);
    const centreZ = middle(z - offset[2] + z0, z - offset[2] + z1);
    const heightmap = json.project_start_to_heightmap;
    const y = typeof heightmap === 'string' ? startY + this.heightAt(centreX, centreZ, !heightmap.startsWith('OCEAN_FLOOR')) : startY - offset[1];

    const spot: Position = [centreX, y + offset[1], centreZ];
    // The first layer of a piece is in the ground.
    this.first = { element, corner: [x - offset[0], y - 1 - y0, z - offset[2]], rotation, startY };
    // It only counts for later pieces there.
    if (this.data.version === '1.21.1') return spot;
    const padding = json.dimension_padding;
    const [below, above] = typeof padding === 'number' ? [padding, padding] : [numberOr(asObject(padding).bottom, 0), numberOr(asObject(padding).top, 0)];
    if ((below !== 0 || above !== 0) && (y - 1 < minY + below || y - 1 + y1 - y0 > minY + height - 1 - above)) return null;
    return spot;
  }

  private templateOf(element: JsonObject): Template {
    if (Array.isArray(element.elements)) return this.templateOf(asObject(element.elements[0]));
    if (typeof element.location !== 'string') return { size: [1, 1, 1], jigsaws: [{ name: 'minecraft:bottom', at: [0, 0, 0] }] };
    return this.data.templates[withNamespace(element.location)];
  }

  private boundsOf(element: JsonObject, rotation: Rotation): Box {
    if (Array.isArray(element.elements)) {
      return element.elements.map(child => this.boundsOf(asObject(child), rotation))
        .reduce((all, box) => boxAround([Math.min(all[0], box[0]), Math.min(all[1], box[1]), Math.min(all[2], box[2])], [Math.max(all[3], box[3]), Math.max(all[4], box[4]), Math.max(all[5], box[5])]));
    }
    const [width, height, depth] = this.templateOf(element).size;
    return boxAround([0, 0, 0], rotate([width - 1, height - 1, depth - 1], rotation));
  }

  private pickHeight(random: JavaRandom, json: Json): number {
    const { minY, height } = this.config;
    const anchor = (value: Json): number => {
      const { absolute, above_bottom: above, below_top: below } = asObject(value);
      return typeof absolute === 'number' ? absolute : typeof above === 'number' ? minY + above : minY + height - 1 - numberOr(below, 0);
    };
    const { type, value, min_inclusive: low, max_inclusive: high, inner: innerJson, plateau: plateauJson, distribution } = asObject(json);
    const kind = withoutNamespace(type);
    if (kind === '') return anchor(json);
    if (kind === 'constant') return anchor(value);
    if (kind === 'weighted_list') {
      const options = Array.isArray(distribution) ? distribution.map(asObject).map(entry => ({ weight: numberOr(entry.weight, 1), data: entry.data })) : [];
      return options.length > 0 ? this.pickHeight(random, pickWeighted(random, options).data) : 0;
    }
    const min = anchor(low);
    const max = anchor(high);
    const inner = numberOr(innerJson, 1);
    if (kind === 'biased_to_bottom') return max - min - inner + 1 <= 0 ? min : random.nextInt(random.nextInt(max - min - inner + 1) + inner) + min;
    if (kind === 'very_biased_to_bottom') {
      if (max - min - inner + 1 <= 0) return min;
      const upper = spreadIfAny(random, min + inner, max);
      return spreadIfAny(random, min, spreadIfAny(random, min, upper - 1) - 1 + inner);
    }
    if (min > max) return min;
    const plateau = numberOr(plateauJson, 0);
    if (kind === 'uniform' || plateau >= max - min) return spread(random, min, max);
    const slope = Math.floor((max - min - plateau) / 2);
    return min + spread(random, 0, max - min - slope) + spread(random, 0, slope);
  }
}
