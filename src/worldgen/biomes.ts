import { Climate, type RandomState } from 'deepslate/worldgen';
import { compileAtCorners, type CompiledDensity, type Corner } from './compileDensity.ts';
import { asObject, withNamespace, withoutNamespace, type Json } from './types.ts';

const END_BIOMES = ['the_end', 'end_highlands', 'end_midlands', 'small_end_islands', 'end_barrens'].map(withNamespace);

interface ClimateEntry {
  biome: string;
  parameters: Json;
}

function climateEntries(source: Json): ClimateEntry[] {
  const { biomes } = asObject(source);
  if (!Array.isArray(biomes)) return [];
  return biomes.map(asObject).flatMap(({ biome, parameters }) =>
    (typeof biome === 'string' ? [{ biome: withNamespace(biome), parameters }] : []));
}

/** All biomes a dimension can have. Positions in this list serve as biome indices everywhere else. */
export function listBiomes(source: Json): string[] {
  const { type, biome, biomes } = asObject(source);
  switch (withoutNamespace(type)) {
    case 'multi_noise': {
      const ids = [...new Set(climateEntries(source).map(entry => entry.biome))];
      return ids.length > 0 ? ids : ['minecraft:plains'];
    }
    case 'checkerboard':
      return [biomes].flat().filter((id): id is string => typeof id === 'string' && !id.startsWith('#')).map(withNamespace);
    case 'the_end': return END_BIOMES;
    default: return [typeof biome === 'string' ? withNamespace(biome) : 'minecraft:plains'];
  }
}

interface ClimateNode {
  space: { min: number; max: number }[];
  children?: ClimateNode[];
  thing?: () => number;
}

const DIMENSIONS = 7;

/** deepslate's search tree for climates, flattened into arrays: same results, much faster. */
class ClimateTree {
  /** Per node: min and max of each climate parameter. */
  private readonly bounds: number[] = [];
  private readonly children: number[][] = [];
  private readonly biome: number[] = [];
  private lastLeaf = -1;
  private best = -1;
  private bestDistance = Infinity;

  constructor(root: ClimateNode) {
    this.add(root);
  }

  /** As numbers for the graphics card: per node 7 lower bounds, the node after its children, 7 upper bounds, its biome or -1. */
  flatten(): Float32Array<ArrayBuffer> {
    const count = this.children.length;
    const flat = new Float32Array(count * 16);
    // Children follow their parent.
    const next = new Array<number>(count);
    for (let node = count - 1; node >= 0; node -= 1) {
      const last = this.children[node].at(-1);
      next[node] = last === undefined ? node + 1 : next[last];
      for (let i = 0; i < DIMENSIONS; i += 1) {
        flat[node * 16 + i] = this.bounds[(node * DIMENSIONS + i) * 2];
        flat[node * 16 + 8 + i] = this.bounds[(node * DIMENSIONS + i) * 2 + 1];
      }
      flat[node * 16 + 7] = next[node];
      flat[node * 16 + 15] = this.biome[node];
    }
    return flat;
  }

  find(target: Float64Array): number {
    // Neighbouring places mostly share a biome, so the previous result is a good first guess.
    this.best = this.lastLeaf;
    this.bestDistance = this.best < 0 ? Infinity : this.distance(this.best, target, Infinity);
    if (this.children[0].length === 0) this.best = 0;
    else this.search(0, target);
    this.lastLeaf = this.best;
    return this.biome[this.best];
  }

  private add(node: ClimateNode): number {
    const index = this.children.length;
    const children: number[] = [];
    this.children.push(children);
    this.biome.push(node.children ? -1 : node.thing!());
    for (const { min, max } of node.space) this.bounds.push(min, max);
    for (const child of node.children ?? []) children.push(this.add(child));
    return index;
  }

  /** Squared distance, or anything above `limit` once it exceeds that. */
  private distance(node: number, target: Float64Array, limit: number): number {
    const { bounds } = this;
    let at = node * DIMENSIONS * 2;
    let sum = 0;
    for (let i = 0; i < DIMENSIONS && sum < limit; i += 1, at += 2) {
      const value = target[i];
      const below = bounds[at] - value;
      const above = value - bounds[at + 1];
      const d = above > 0 ? above : below > 0 ? below : 0;
      sum += d * d;
    }
    return sum;
  }

  private search(node: number, target: Float64Array) {
    for (const child of this.children[node]) {
      const distance = this.distance(child, target, this.bestDistance);
      if (distance >= this.bestDistance) continue;
      if (this.children[child].length > 0) {
        this.search(child, target);
      } else {
        this.best = child;
        this.bestDistance = distance;
      }
    }
  }
}

/** What decides about biomes, in the order of climate parameters. */
export function climateFunctions({ router }: RandomState) {
  return [router.temperature, router.vegetation, router.continents, router.erosion, router.depth, router.ridges];
}

/** Finds the biome at a position, as an index into `listBiomes`. */
export class BiomeSampler {
  private readonly kind: string;
  private readonly count: number;
  private readonly checkerScale: number = 2;
  private readonly tree?: ClimateTree;
  private readonly climate: CompiledDensity;
  private readonly corner: Corner;
  private readonly target = new Float64Array(DIMENSIONS);
  private column = '';

  constructor(source: Json, randomState: RandomState) {
    const json = asObject(source);
    const ids = listBiomes(source);
    this.count = ids.length;
    this.kind = this.count < 2 ? 'fixed' : withoutNamespace(json.type);
    if (this.kind === 'checkerboard') this.checkerScale = Number(json.scale ?? 2);
    if (this.kind === 'multi_noise') {
      const points = climateEntries(source).map(({ biome, parameters }) => {
        const index = ids.indexOf(biome);
        return [Climate.ParamPoint.fromJson(parameters), () => index] as [Climate.ParamPoint, () => number];
      });
      this.tree = new ClimateTree((new Climate.RTree(points) as unknown as { root: ClimateNode }).root);
    }
    this.climate = compileAtCorners(
      climateFunctions(randomState),
      { rows: 1, firstRow: 0, cellHeight: 4 },
    );
    this.corner = {
      x: 0,
      z: 0,
      flat: new Float64Array(this.climate.flatSize),
      blended: new Float64Array(this.climate.blendedSize),
      values: new Float64Array(0),
    };
  }

  /** Whether `find` works, and cells of 4 blocks are all it needs. */
  get usesClimate(): boolean {
    return this.kind === 'multi_noise';
  }

  /** The search tree for the graphics card, or null if there is none. */
  flattenTree(): Float32Array<ArrayBuffer> | null {
    return this.tree?.flatten() ?? null;
  }

  /** The biome at a height, given the climate of its column. */
  find(y: number, climate: (index: number, y: number) => number): number {
    for (let i = 0; i < 6; i += 1) this.target[i] = climate(i, (y >> 2) * 4);
    return this.tree!.find(this.target);
  }

  at(x: number, y: number, z: number): number {
    const quartX = x >> 2;
    const quartY = y >> 2;
    const quartZ = z >> 2;
    switch (this.kind) {
      case 'multi_noise':
        this.moveTo(quartX, quartZ);
        for (let i = 0; i < 6; i += 1) this.target[i] = this.evaluate(i, quartY);
        return this.tree!.find(this.target);
      case 'the_end': {
        const sectionX = x >> 4;
        const sectionZ = z >> 4;
        if (sectionX * sectionX + sectionZ * sectionZ <= 4096) return 0;
        this.moveTo((sectionX * 2 + 1) * 2, (sectionZ * 2 + 1) * 2);
        const erosion = this.evaluate(3, quartY);
        return erosion > 0.25 ? 1 : erosion >= -0.0625 ? 2 : erosion < -0.21875 ? 3 : 4;
      }
      case 'checkerboard': {
        const shift = this.checkerScale + 2;
        return ((((quartX >> shift) + (quartZ >> shift)) % this.count) + this.count) % this.count;
      }
      default: return 0;
    }
  }

  private moveTo(quartX: number, quartZ: number) {
    const column = `${quartX},${quartZ}`;
    if (column === this.column) return;
    this.column = column;
    this.corner.x = quartX * 4;
    this.corner.z = quartZ * 4;
    this.climate.select(this.corner);
    this.climate.setup();
  }

  private evaluate(index: number, quartY: number): number {
    this.corner.blended.fill(NaN);
    return this.climate.inner(index, quartY);
  }
}
