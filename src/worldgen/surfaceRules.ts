import { Identifier, type RandomState } from 'deepslate/worldgen';
import { FastNormalNoise } from './fastNoise.ts';
import { hash } from './hash.ts';
import { asObject, blockName, withNamespace, withoutNamespace, type Biome, type DimensionConfig, type Json } from './types.ts';

const BAND_COUNT = 192;

/** Stands for a biome that is only looked up if a rule asks for it. */
export const UNKNOWN_BIOME = -1;

/** The position a surface rule is asked about. */
export interface SurfacePosition {
  x: number;
  y: number;
  z: number;
  biome: number;
  /** How many blocks below air this is, 1 being the surface. */
  depth: number;
  /** Y of the water surface above, or -Infinity. */
  waterY: number;
  /** Minecraft's estimate of the surface, which separates it from caves. */
  preliminaryY: number;
  steep: boolean;
}

type Condition = () => boolean;
type Rule = () => number;

const BADLANDS_BLOCKS = [
  'terracotta', 'orange_terracotta', 'yellow_terracotta', 'brown_terracotta', 'red_terracotta', 'white_terracotta',
  'light_gray_terracotta',
].map(withNamespace);

/** Ids of all blocks a surface rule can place. */
export function listSurfaceBlocks(rule: Json): string[] {
  const ids = new Set<string>();
  const visit = (node: Json) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const { type, sequence, then_run, result_state } = asObject(node);
    if (result_state && blockName(result_state) !== 'minecraft:air') ids.add(blockName(result_state));
    if (withoutNamespace(type) === 'bandlands') BADLANDS_BLOCKS.forEach(id => ids.add(id));
    if (sequence) visit(sequence);
    if (then_run) visit(then_run);
  };
  visit(rule);
  return [...ids];
}

/** Whether precipitation at this height falls as snow. */
export function isFrozen({ temperature, precipitation }: Biome, y: number): boolean {
  return precipitation && temperature - Math.max(0, y - 80) * 0.00125 < 0.15;
}

/** Decides which block lies where, following the `surface_rule` of the dimension. */
export class SurfaceRules {
  readonly position: SurfacePosition = {
    x: 0, y: 0, z: 0, biome: 0, depth: 1, waterY: -Infinity, preliminaryY: -Infinity, steep: false,
  };

  /** Gives the biome at `position` if that is unknown. */
  findBiome: () => number = () => 0;

  private readonly config: DimensionConfig;
  private readonly biomes: Biome[];
  private readonly blockIndex: Map<string, number>;
  private readonly randomState: RandomState;
  private readonly noises = new Map<string, FastNormalNoise>();
  private readonly rule: Rule;
  private readonly defaultBlock: number;

  // Values that stay the same within a column.
  private columnX = NaN;
  private columnZ = NaN;
  private column = 0;
  private surfaceDepth = 0;
  private secondary = NaN;

  constructor(config: DimensionConfig, biomes: Biome[], blocks: string[], randomState: RandomState) {
    this.config = config;
    this.biomes = biomes;
    this.blockIndex = new Map(blocks.map((id, index) => [id, index]));
    this.randomState = randomState;
    this.defaultBlock = this.block(config.defaultBlock);
    this.rule = this.compileRule(config.surfaceRule);
  }

  /** Index of the block at `position`. */
  evaluate(): number {
    const { x, z } = this.position;
    if (x !== this.columnX || z !== this.columnZ) {
      this.columnX = x;
      this.columnZ = z;
      this.column += 1;
      this.secondary = NaN;
      this.surfaceDepth = Math.floor(this.noise('minecraft:surface').sample(x, 0, z) * 2.75 + 3 + hash(x, z, 31) * 0.25);
    }
    const block = this.rule();
    return block < 0 ? this.defaultBlock : block;
  }

  private biome(): number {
    const { position } = this;
    if (position.biome === UNKNOWN_BIOME) position.biome = this.findBiome();
    return position.biome;
  }

  private block(id: string): number {
    return this.blockIndex.get(id) ?? 0;
  }

  private noise(id: string): FastNormalNoise {
    let noise = this.noises.get(id);
    if (!noise) {
      noise = new FastNormalNoise(this.randomState.getOrCreateNoise(Identifier.parse(id)));
      this.noises.set(id, noise);
    }
    return noise;
  }

  private compileRule(json: Json): Rule {
    const rule = asObject(json);
    switch (withoutNamespace(rule.type)) {
      case 'sequence': {
        const rules = (Array.isArray(rule.sequence) ? rule.sequence : []).map(child => this.compileRule(child));
        return () => {
          for (let i = 0; i < rules.length; i += 1) {
            const block = rules[i]();
            if (block >= 0) return block;
          }
          return -1;
        };
      }
      case 'condition': {
        const condition = this.compileCondition(rule.if_true);
        const then = this.compileRule(rule.then_run);
        return () => (condition() ? then() : -1);
      }
      case 'block': {
        const block = this.block(blockName(rule.result_state));
        return () => block;
      }
      case 'bandlands': return this.compileBands();
      default: return () => -1;
    }
  }

  /** The colored stripes of the badlands. */
  private compileBands(): Rule {
    const random = this.randomState.random.fromHashOf('minecraft:clay_bands');
    const [plain, orange, yellow, brown, red, white, lightGray] = BADLANDS_BLOCKS.map(id => this.block(id));
    const bands: number[] = Array(BAND_COUNT).fill(plain);
    for (let i = random.nextInt(5) + 1; i < BAND_COUNT; i += random.nextInt(5) + 2) bands[i] = orange;
    const addBands = (minWidth: number, block: number) => {
      const count = 6 + random.nextInt(10);
      for (let n = 0; n < count; n += 1) {
        const width = minWidth + random.nextInt(3);
        const start = random.nextInt(BAND_COUNT);
        for (let i = start; i < Math.min(BAND_COUNT, start + width); i += 1) bands[i] = block;
      }
    };
    addBands(1, yellow);
    addBands(2, brown);
    addBands(1, red);
    const count = 9 + random.nextInt(7);
    for (let n = 0, at = 0; n < count && at < BAND_COUNT; n += 1, at += random.nextInt(16) + 4) {
      bands[at] = white;
      if (at > 1 && random.nextInt(2) === 1) bands[at - 1] = lightGray;
      if (at + 1 < BAND_COUNT && random.nextInt(2) === 1) bands[at + 1] = lightGray;
    }
    const offsets = this.noise('minecraft:clay_bands_offset');
    const { position } = this;
    return () => {
      const offset = Math.round(offsets.sample(position.x, 0, position.z) * 4);
      return bands[(((position.y + offset) % BAND_COUNT) + BAND_COUNT) % BAND_COUNT];
    };
  }

  private anchor(json: Json): number {
    const anchor = asObject(json);
    const { minY, height } = this.config;
    if (anchor.above_bottom !== undefined) return minY + Number(anchor.above_bottom);
    if (anchor.below_top !== undefined) return minY + height - 1 - Number(anchor.below_top);
    return Number(anchor.absolute ?? 0);
  }

  private compileCondition(json: Json): Condition {
    const condition = asObject(json);
    const { position } = this;
    switch (withoutNamespace(condition.type)) {
      case 'biome': {
        const ids = [condition.biome_is].flat().filter(id => typeof id === 'string').map(withNamespace);
        const included = this.biomes.map(biome => ids.includes(biome.id));
        return () => included[this.biome()];
      }
      case 'noise_threshold': {
        const noise = this.noise(withNamespace(String(condition.noise)));
        const min = Number(condition.min_threshold);
        const max = Number(condition.max_threshold);
        if (condition.is_3d === true) {
          return () => {
            const value = noise.sample(position.x, position.y, position.z);
            return value >= min && value <= max;
          };
        }
        let column = -1;
        let result = false;
        return () => {
          if (column !== this.column) {
            column = this.column;
            const value = noise.sample(position.x, 0, position.z);
            result = value >= min && value <= max;
          }
          return result;
        };
      }
      case 'vertical_gradient': {
        const low = this.anchor(condition.true_at_and_below);
        const high = this.anchor(condition.false_at_and_above);
        return () => {
          const { x, y, z } = position;
          if (y <= low) return true;
          if (y >= high) return false;
          return hash(x, z, y * 31 + low) < (high - y) / (high - low);
        };
      }
      case 'y_above': {
        const anchor = this.anchor(condition.anchor);
        const multiplier = Number(condition.surface_depth_multiplier ?? 0);
        const withDepth = condition.add_stone_depth === true;
        return () =>
          position.y + (withDepth ? position.depth : 0) >= anchor + this.surfaceDepth * multiplier;
      }
      case 'water': {
        const offset = Number(condition.offset ?? 0);
        const multiplier = Number(condition.surface_depth_multiplier ?? 0);
        const withDepth = condition.add_stone_depth === true;
        return () =>
          position.y + (withDepth ? position.depth : 0) >= position.waterY + offset + this.surfaceDepth * multiplier;
      }
      case 'temperature': return () => isFrozen(this.biomes[this.biome()], position.y);
      case 'steep': return () => position.steep;
      case 'hole': return () => this.surfaceDepth <= 0;
      case 'above_preliminary_surface': return () => position.y >= position.preliminaryY + this.surfaceDepth - 8;
      case 'not': {
        const inverted = this.compileCondition(condition.invert);
        return () => !inverted();
      }
      case 'stone_depth': {
        if (condition.surface_type === 'ceiling') return () => false; // ceilings are never seen
        const limit = 1 + Number(condition.offset ?? 0);
        const withSurface = condition.add_surface_depth === true;
        const range = Number(condition.secondary_depth_range ?? 0);
        return () => {
          let depth = limit + (withSurface ? this.surfaceDepth : 0);
          if (range !== 0) {
            if (Number.isNaN(this.secondary)) {
              this.secondary = this.noise('minecraft:surface_secondary').sample(position.x, 0, position.z);
            }
            depth += Math.trunc(((this.secondary + 1) / 2) * range);
          }
          return position.depth <= depth;
        };
      }
      default: return () => false;
    }
  }
}
