/**
 * Minecraft 26.3 rewrote its worldgen files: other names for folders, fields and functions, but mostly the same
 * meaning. This puts them into the format used before, which the rest of the program reads. What has no counterpart
 * there is left alone, so that checks.ts reports it.
 */
import { asObject, withNamespace, withoutNamespace, type Category, type Json, type JsonObject, type Registries } from './types.ts';

/** Folders that were renamed. */
const RENAMED: Record<string, Category> = { carver: 'configured_carver', feature: 'configured_feature' };

export const categoryOf = (folder: string) => RENAMED[folder] ?? (folder as Category);

/** All folders that files of a category can be in. */
export function foldersOf(category: Category): string[] {
  if (category.startsWith('dimension')) return [category];
  const newer = Object.keys(RENAMED).find(folder => RENAMED[folder] === category);
  return [category, ...(newer ? [newer] : [])].map(folder => `worldgen/${folder}`);
}

export function fromModern(category: Category, json: Json): Json {
  switch (category) {
    case 'noise': return noise(json);
    case 'density_function': return densityFunction(json);
    case 'noise_settings': return noiseSettings(json);
    case 'dimension': return dimension(json);
    case 'material_rule': return states(json);
    case 'configured_feature':
    case 'placed_feature': return feature(json);
    default: return json;
  }
}

const isObject = (json: Json): json is JsonObject => typeof json === 'object' && json !== null && !Array.isArray(json);

// ---- blocks ---------------------------------------------------------------------------------------------------------

/** A block state, from its name alone or with the new names of the fields. */
function blockState(json: Json): Json {
  if (typeof json === 'string') return { Name: json };
  const { id, properties } = asObject(json);
  return typeof id === 'string' ? { Name: id, ...(properties === undefined ? {} : { Properties: properties }) } : json;
}

/** Renames the states in surface rules. */
function states(json: Json): Json {
  if (Array.isArray(json)) return json.map(states);
  if (!isObject(json)) return json;
  return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, key === 'result_state' ? blockState(value) : states(value)]));
}

// ---- noise ----------------------------------------------------------------------------------------------------------

/** Standard deviation of one octave, as Minecraft assumes since 26.3. */
const DEVIATION = 0.2702247831245211;

/** How far apart the first and last octave are that count. */
function spanOf(amplitudes: number[]): number {
  const used = amplitudes.flatMap((amplitude, i) => (amplitude === 0 ? [] : [i]));
  return used.length === 0 ? 0 : used[used.length - 1] - used[0];
}

function noise(json: Json): Json {
  const { base_octave: firstOctave, base_amplitude: base = 1, octave_count: count = 1, normalize = true, amplitude_modifiers: modifiers } = asObject(json);
  if (typeof firstOctave !== 'number' || typeof base !== 'number' || typeof count !== 'number') return json;
  const total = 2 ** (count - 1) / (2 ** count - 1);
  const factors = Array.isArray(modifiers) && modifiers.length > 0 ? modifiers.map(Number) : Array<number>(count).fill(1);
  const span = spanOf(factors);
  const octaves = factors.map((factor, i) => base * (normalize === false ? 1 : total) * factor * 0.5 ** i);
  let scale = 1;
  if (normalize === 'legacy') scale = (base * 0.5) / 3 / (0.1 * (1 + 1 / (span + 1)));
  else if (normalize !== false) {
    const sum = octaves.reduce((all, octave) => all + octave, 0);
    const deviation = Math.hypot(...octaves.map(octave => octave * DEVIATION));
    scale = deviation === 0 ? 0 : sum / 3 / (deviation * Math.SQRT2);
  }
  // The old format scales the octaves by itself, so take that out.
  const old = (1 / 6 / (0.1 * (1 + 1 / (span + 1)))) * total;
  return { firstOctave, amplitudes: octaves.map((octave, i) => (octave * scale) / (old * 0.5 ** i)) };
}

// ---- density functions ----------------------------------------------------------------------------------------------

const RENAMED_FUNCTIONS: Record<string, string> = { reciprocal: 'invert', cache: 'cache_once' };
const WITH_INPUT = new Set(['abs', 'square', 'cube', 'half_negative', 'quarter_negative', 'squeeze', 'invert', 'blend_density', 'cache_once']);

/** The islands around the origin, next to `end_outer_islands`. */
const MAIN_ISLAND = JSON.stringify([0, 0.0078125, 8, 80, -100, 100, 'minecraft:euclidean', [0, 0, 0]]);

const add = (a: Json, b: Json): Json => ({ type: 'minecraft:add', argument1: typeof b === 'number' ? b : a, argument2: typeof b === 'number' ? a : b });
const multiply = (a: Json, b: Json): Json => ({ type: 'minecraft:mul', argument1: typeof b === 'number' ? b : a, argument2: typeof b === 'number' ? a : b });
const negate = (a: Json): Json => (typeof a === 'number' ? -a : multiply(-1, a));
const typeOf = (json: Json) => withoutNamespace(asObject(json).type);

/** What an upscaled function says about the cells it is interpolated in. */
interface Cells { cell: [xz: number, y: number]; isRough: boolean }

function upscaled(node: JsonObject): Json {
  const axes = [node.x, node.y, node.z].map(asObject);
  const [x, y, z] = axes.map(axis => Number(axis.cell_size ?? 1));
  const isRough = x !== z || axes.some(axis => axis.cell_size !== 1 && withoutNamespace(axis.mode) !== 'interpolate_linear');
  return { type: 'minecraft:interpolated', argument: node.input, cell: [x, y], isRough };
}

/** Takes apart the way Minecraft writes the main island of the end. */
function isMainIsland(json: Json): boolean {
  const slice = asObject(json);
  const product = asObject(slice.input);
  // These are converted already: 0.0078125 * (-8 + clamp(100 + -1 * distance)).
  const difference = asObject(product.argument2);
  const clamp = asObject(difference.argument2);
  const inner = asObject(clamp.input);
  const distance = asObject(asObject(inner.argument2).argument2);
  if (withoutNamespace(slice.type) !== 'slice' || slice.axis !== 'y' || withoutNamespace(distance.type) !== 'distance_to_point') return false;
  return JSON.stringify([
    slice.coordinate, product.argument1, -Number(difference.argument1), clamp.max, clamp.min, inner.argument1, withNamespace(String(distance.metric)), distance.point,
  ]) === MAIN_ISLAND;
}

function densityFunction(json: Json): Json {
  if (Array.isArray(json)) return json.map(densityFunction);
  if (!isObject(json)) return json;
  const node = Object.fromEntries(Object.entries(json).map(([key, child]) => [key, densityFunction(child)])) as JsonObject;
  let type = withoutNamespace(node.type);
  if (type in RENAMED_FUNCTIONS) type = RENAMED_FUNCTIONS[type];
  const { input, left, right } = node;
  if (WITH_INPUT.has(type) && input !== undefined) return { type: `minecraft:${type}`, argument: input };
  switch (type) {
    case 'interpolated': {
      if (input === undefined) return node;
      return { type: 'minecraft:interpolated', argument: input, cell: [Number(node.cell_size_xz), Number(node.cell_size_y)], isRough: false };
    }
    case 'upscale': return upscaled(node);
    case 'add': {
      if (left === undefined) return node;
      // Structures change terrain around them, which only Minecraft knows.
      if (typeOf(right) === 'beardifier') return left;
      return typeOf(left) === 'beardifier' ? right : add(left, right);
    }
    case 'sub': return typeof right === 'number' ? add(left, -right) : add(left, negate(right));
    case 'mul': return left === undefined ? node : multiply(left, right);
    case 'div': return typeof right === 'number' ? multiply(left, 1 / right) : multiply(left, { type: 'minecraft:invert', argument: right });
    case 'negate': return negate(input);
    case 'min':
    case 'max': {
      if (left === undefined) return node;
      if (type === 'max' && typeOf(right) === 'end_outer_islands' && isMainIsland(left)) return { type: 'minecraft:end_islands' };
      return { type: `minecraft:${type}`, argument1: left, argument2: right };
    }
    case 'lerp': {
      const { alpha, first, second } = node;
      if (first === undefined) return node;
      // Only matters where old worlds meet new terrain.
      if (typeOf(alpha) === 'blend_alpha') return second;
      return add(first, multiply(alpha, add(negate(first), second)));
    }
    case 'gradient': {
      const { from_coordinate: from, to_coordinate: to, tiling = 'clamp_to_edge' } = node;
      const [low, high] = [from, to].map(anchor => (typeof anchor === 'number' ? anchor : asObject(anchor).absolute));
      if (node.axis !== 'y' || withoutNamespace(tiling) !== 'clamp_to_edge' || typeof low !== 'number' || typeof high !== 'number') return node;
      return { type: 'minecraft:y_clamped_gradient', from_y: low, to_y: high, from_value: node.from_value, to_value: node.to_value };
    }
    case 'noise': {
      const { shift_x = 0, shift_y = 0, shift_z = 0 } = node;
      if (shift_x === 0 && shift_y === 0 && shift_z === 0) return node;
      return { ...node, type: 'minecraft:shifted_noise', shift_x, shift_y, shift_z };
    }
    case 'shift':
    case 'shift_a':
    case 'shift_b': return node.noise === undefined ? node : { type: node.type, argument: node.noise };
    case 'constant': return node.value === undefined ? node : { type: node.type, argument: node.value };
    default: return node;
  }
}

/** The cells of all interpolated functions that a function leads to. */
export function cellsOf(json: Json, functions: Record<string, Json>): Cells[] {
  const cells: Cells[] = [];
  const seen = new Set<Json>();
  const visit = (node: Json) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (typeof node === 'string') {
      const id = node.includes(':') ? node : withNamespace(node);
      if (seen.has(id) || !(id in functions)) return;
      seen.add(id);
      visit(functions[id]);
    } else if (isObject(node)) {
      if (Array.isArray(node.cell)) cells.push(node as unknown as Cells);
      Object.values(node).forEach(visit);
    }
  };
  visit(json);
  return cells;
}

// ---- dimensions -----------------------------------------------------------------------------------------------------

function noiseSettings(json: Json): Json {
  const settings = asObject(json);
  const { chunk_surface_level: surface, ...router } = asObject(settings.noise_router);
  if (settings.material_rule === undefined && surface === undefined) return json;
  return {
    ...settings,
    default_block: blockState(settings.default_block),
    default_fluid: blockState(settings.default_fluid),
    noise_router: densityFunction(surface === undefined ? router : { ...router, preliminary_surface_level: surface }),
    surface_rule: states(settings.material_rule),
  };
}

function dimension(json: Json): Json {
  const { generator, ...rest } = asObject(json);
  const { settings } = asObject(generator);
  return isObject(settings) ? { ...rest, generator: { ...asObject(generator), settings: noiseSettings(settings) } } : json;
}

/** A surface rule with all the rules and conditions in it that are files of their own. */
export function resolveRule(json: Json, registries: Pick<Registries, 'material_rule' | 'material_condition'>): Json {
  const missing = new Set<string>();
  const follow = (node: Json, from: 'material_rule' | 'material_condition', path: string[]): Json => {
    if (typeof node === 'string') {
      const id = withNamespace(node);
      if (path.includes(`${from} ${id}`)) throw new Error(`The ${from.replace('_', ' ')} ${id} leads back to itself.`);
      if (!(id in registries[from])) missing.add(`${from.replace('_', ' ')} ${id}`);
      return follow(registries[from][id], from, [...path, `${from} ${id}`]);
    }
    if (!isObject(node)) return node;
    const rule = { ...node };
    if (Array.isArray(rule.sequence)) rule.sequence = rule.sequence.map(child => follow(child, 'material_rule', path));
    if (rule.then_run !== undefined) rule.then_run = follow(rule.then_run, 'material_rule', path);
    if (rule.if_true !== undefined) rule.if_true = follow(rule.if_true, 'material_condition', path);
    if (rule.invert !== undefined) rule.invert = follow(rule.invert, 'material_condition', path);
    return rule;
  };
  const rule = follow(json, 'material_rule', []);
  if (missing.size > 0) throw new Error(`Files that this world needs are missing: ${[...missing].slice(0, 5).join(', ')}. Perhaps it needs another pack, or another Minecraft version.`);
  return withoutVeins(rule);
}

/** Ore veins were no surface rule before, and are not shown. */
function withoutVeins(json: Json): Json {
  const rule = asObject(json);
  if (!Array.isArray(rule.sequence)) return json;
  return { ...rule, sequence: rule.sequence.filter(child => typeOf(child) !== 'ore_vein').map(withoutVeins) };
}

/** Since 26.4 the main block of a dimension is just what its last rule places. */
export function lastBlock(json: Json): Json {
  const { type, sequence, result_state: state } = asObject(json);
  if (Array.isArray(sequence)) return lastBlock(sequence[sequence.length - 1]);
  return withoutNamespace(type) === 'block' ? state : undefined;
}

// ---- features -------------------------------------------------------------------------------------------------------

const FEATURE_FIELDS = new Set(['feature', 'default', 'feature_true', 'feature_false']);
const STATE_FIELDS = new Set(['state', 'data', 'stem_state', 'hat_state', 'trunk_provider', 'foliage_provider']);

/** Puts the settings of a feature back under `config`, for forests.ts. */
function feature(json: Json): Json {
  if (!isObject(json)) return json;
  if (json.placement !== undefined) return { ...json, feature: feature(json.feature) };
  if (json.type === undefined || json.config !== undefined) return json;
  const { type, ...config } = json;
  return { type, config: settingsOf(config, withoutNamespace(type).endsWith('selector')) };
}

function settingsOf(json: Json, isSelector: boolean): Json {
  if (Array.isArray(json)) return json.map(child => settingsOf(child, isSelector));
  if (!isObject(json)) return json;
  if (typeof json.id === 'string') return blockState(json);
  return Object.fromEntries(Object.entries(json).map(([key, value]) => {
    if (isSelector && (FEATURE_FIELDS.has(key) || key === 'data')) return [key, feature(value)];
    if (isSelector && key === 'features' && Array.isArray(value)) {
      return [key, value.map(child => (isObject(child) && child.type === undefined && child.placement === undefined ? settingsOf(child, true) : feature(child)))];
    }
    return [key, STATE_FIELDS.has(key) && typeof value === 'string' ? blockState(value) : settingsOf(value, isSelector)];
  }));
}
