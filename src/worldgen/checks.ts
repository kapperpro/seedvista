/** Finds everything in the files of a world that cannot be shown like Minecraft would, so that nothing is wrong silently. */
import { carverConfig, carversOf } from './carvers.ts';
import { asObject, blockName, withNamespace, withoutNamespace, type Json, type Registries } from './types.ts';

const names = (text: string) => new Set(text.trim().split(/\s+/));

type Kind = 'function' | 'noise' | 'spline';

/** Density function types that can be evaluated, with the fields that lead to other files. */
const FUNCTIONS: Record<string, Record<string, Kind>> = {
  ...Object.fromEntries(['beardifier', 'blend_alpha', 'blend_offset', 'constant', 'end_islands', 'old_blended_noise', 'y_clamped_gradient'].map(type => [type, {}])),
  ...Object.fromEntries(
    `abs blend_density cache_2d cache_all_in_cell cache_once cube flat_cache half_negative interpolated invert quarter_negative square squeeze`
      .split(' ').map(type => [type, { argument: 'function' as const }]),
  ),
  ...Object.fromEntries(['add', 'mul', 'min', 'max'].map(type => [type, { argument1: 'function' as const, argument2: 'function' as const }])),
  ...Object.fromEntries(['shift', 'shift_a', 'shift_b'].map(type => [type, { argument: 'noise' as const }])),
  clamp: { input: 'function' },
  find_top_surface: { density: 'function', upper_bound: 'function' },
  noise: { noise: 'noise' },
  range_choice: { input: 'function', when_in_range: 'function', when_out_of_range: 'function' },
  shifted_noise: { shift_x: 'function', shift_y: 'function', shift_z: 'function', noise: 'noise' },
  spline: { spline: 'spline' },
  weird_scaled_sampler: { input: 'function', noise: 'noise' },
};
const BIOME_SOURCES = names('fixed multi_noise checkerboard the_end');
const RULES = names('sequence condition block bandlands');
const CONDITIONS = names(`above_preliminary_surface biome hole noise_threshold not steep stone_depth temperature
  vertical_gradient water y_above`);
const CARVERS = names('cave nether_cave canyon');
const FLOATS = names('constant uniform trapezoid');
const HEIGHTS = names('constant uniform');
const COUNTS = names('constant uniform biased_to_bottom very_biased_to_bottom');

/** A few names, and how many more there are. */
export function list(items: Iterable<string>, limit = 5): string {
  const all = [...items];
  return all.length > limit ? `${all.slice(0, limit).join(', ')} and ${all.length - limit} more` : all.join(', ');
}

interface Parts {
  /** Density functions that shape the terrain or decide about biomes, by what they are for. */
  functions: Record<string, Json>;
  surfaceRule: Json;
  biomeSource: Json;
  defaultFluid: Json;
  /** Biomes the dimension can have. */
  biomes: string[];
}

/** Ways in which the terrain shown differs from Minecraft's. Throws if Minecraft could not make it either. */
export function findDifferences(parts: Parts, registries: Pick<Registries, 'noise' | 'density_function' | 'biome' | 'configured_carver'>): string[] {
  const missing = new Set<string>();
  const unknown = { function: new Set<string>(), rule: new Set<string>(), condition: new Set<string>() };
  const nameOf = (type: Json) => (typeof type === 'string' ? type : '(none)');

  const needNoise = (json: Json) => {
    if (typeof json === 'string') {
      if (!(withNamespace(json) in registries.noise)) missing.add(`noise ${withNamespace(json)}`);
    } else if (json === undefined) missing.add('a noise that a function needs');
  };
  const visited = new Set<Json>();
  const visitFunction = (json: Json) => {
    if (typeof json === 'number') return;
    if (typeof json === 'string') {
      const id = withNamespace(json);
      if (visited.has(id)) return;
      visited.add(id);
      if (id in registries.density_function) visitFunction(registries.density_function[id]);
      else missing.add(`density function ${id}`);
      return;
    }
    const node = asObject(json);
    const fields = FUNCTIONS[withoutNamespace(node.type)];
    if (!fields) {
      unknown.function.add(nameOf(node.type));
      return;
    }
    for (const [field, kind] of Object.entries(fields)) {
      if (kind === 'noise') needNoise(node[field]);
      else if (kind === 'spline') visitSpline(node[field]);
      else visitFunction(node[field]);
    }
  };
  const visitSpline = (json: Json) => {
    if (typeof json === 'number') return;
    const { coordinate, points } = asObject(json);
    visitFunction(coordinate);
    for (const point of Array.isArray(points) ? points : []) visitSpline(asObject(point).value);
  };
  for (const [purpose, json] of Object.entries(parts.functions)) {
    if (json === undefined) missing.add(`density function for ${purpose}`);
    else visitFunction(json);
  }

  const visitCondition = (json: Json) => {
    const condition = asObject(json);
    const type = withoutNamespace(condition.type);
    if (!CONDITIONS.has(type)) unknown.condition.add(nameOf(condition.type));
    if (type === 'not') visitCondition(condition.invert);
    if (type === 'noise_threshold') needNoise(condition.noise);
    if (type === 'biome' && [condition.biome_is].flat().some(id => typeof id !== 'string' || id.startsWith('#'))) {
      unknown.condition.add('minecraft:biome with a tag');
    }
  };
  const visitRule = (json: Json) => {
    const rule = asObject(json);
    const type = withoutNamespace(rule.type);
    if (!RULES.has(type)) unknown.rule.add(nameOf(rule.type));
    if (type === 'sequence') (Array.isArray(rule.sequence) ? rule.sequence : []).forEach(visitRule);
    if (type === 'condition') {
      visitCondition(rule.if_true);
      visitRule(rule.then_run);
    }
  };
  if (parts.surfaceRule !== undefined) {
    visitRule(parts.surfaceRule);
    for (const id of ['minecraft:surface', 'minecraft:surface_secondary', 'minecraft:clay_bands_offset']) needNoise(id);
  }

  if (missing.size > 0) {
    throw new Error(`Files that this world needs are missing: ${list(missing)}. Minecraft could not load it like this either. Perhaps it needs another pack, or another Minecraft version.`);
  }

  const differences: string[] = [];
  if (unknown.function.size > 0) {
    differences.push(`Terrain shape or biomes are wrong: density functions of type ${list(unknown.function)} are not supported and count as 0.`);
  }
  if (unknown.rule.size > 0 || unknown.condition.size > 0) {
    differences.push(`Surface blocks are wrong in places: rules of type ${list([...unknown.rule, ...unknown.condition])} are not supported and left out.`);
  }
  differences.push(...biomeSourceProblems(parts.biomeSource));
  const fluid = blockName(parts.defaultFluid);
  if (!['minecraft:water', 'minecraft:lava', 'minecraft:air'].includes(fluid)) differences.push(`Seas are made of ${fluid}, but shown as water.`);
  differences.push(...carverProblems(parts.biomes, registries));
  return differences;
}

function biomeSourceProblems(json: Json): string[] {
  const source = asObject(json);
  const type = withoutNamespace(source.type);
  if (!BIOME_SOURCES.has(type)) {
    const name = typeof source.type === 'string' ? `"${source.type}"` : 'without a type';
    return [`Biomes are wrong: the biome source ${name} is not supported, so there is only one biome.`];
  }
  if (type === 'multi_noise') {
    if (!Array.isArray(source.biomes) || source.biomes.length === 0) return ['Biomes are wrong: the list of biomes is empty, so there is only one.'];
    const bad = source.biomes.filter(entry => typeof asObject(entry).biome !== 'string').length;
    if (bad > 0) return [`Biomes are wrong: ${bad} of ${source.biomes.length} entries of the biome source cannot be read and are left out.`];
  }
  if (type === 'checkerboard') {
    const bad = [source.biomes].flat().filter(id => typeof id !== 'string' || id.startsWith('#')).map(id => (typeof id === 'string' ? id : 'unreadable entries'));
    if (bad.length > 0) return [`Biomes are wrong: the checkerboard uses biome tags (${list(bad)}), which are not supported and left out.`];
  }
  if (type === 'fixed' && typeof source.biome !== 'string') return ['Biomes are wrong: the only biome cannot be read, so plains are shown.'];
  return [];
}

function carverProblems(biomes: string[], registries: Pick<Registries, 'biome' | 'configured_carver'>): string[] {
  const left = new Set<string>();
  const rough = new Set<string>();
  const seen = new Set<Json>();
  for (const biome of biomes) {
    for (const reference of carversOf(asObject(registries.biome[biome]).carvers)) {
      if (seen.has(reference)) continue;
      seen.add(reference);
      const name = typeof reference === 'string' ? reference : `one of ${biome}`;
      const carver = asObject(typeof reference === 'string' ? registries.configured_carver[withNamespace(reference)] : reference);
      const config = carverConfig(carver);
      if (carver.type !== undefined && !(Number(config.probability ?? 0) > 0)) continue; // switched off
      if (!CARVERS.has(withoutNamespace(carver.type))) {
        left.add(name);
        continue;
      }
      const shape = asObject(config.shape);
      const floats = withoutNamespace(carver.type) === 'canyon'
        ? [config.vertical_rotation, config.yScale, shape.thickness, shape.distance_factor, shape.horizontal_radius_factor]
        : [config.horizontal_radius_multiplier, config.vertical_radius_multiplier, config.floor_level, config.yScale, config.thickness, config.start_vertical_radius_multiplier];
      const isKnown = (value: Json, types: Set<string>) => {
        const { type } = asObject(value);
        return type === undefined || types.has(withoutNamespace(type));
      };
      if (!isKnown(config.y, HEIGHTS) || !isKnown(config.count, COUNTS) || !floats.every(value => isKnown(value, FLOATS))) rough.add(name);
    }
  }
  return [
    ...(left.size > 0 ? [`Caves are missing: carvers ${list(left)} are not supported and left out.`] : []),
    ...(rough.size > 0 ? [`Caves are in other places: carvers ${list(rough)} use random numbers in a way that is only imitated.`] : []),
  ];
}
