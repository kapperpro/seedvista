/** Works out from a biome's features which trees grow in it, including ones added by datapacks. */
import {
  asObject, blockName, withNamespace, withoutNamespace,
  type Forest, type Json, type Registries, type TreeKind, type TreeShape,
} from './types.ts';

type Weighted = Omit<TreeKind, 'weight'> & { weight: number };

/** Average of an int provider. */
function average(json: Json): number {
  if (typeof json === 'number') return json;
  const provider = asObject(json);
  if (Array.isArray(provider.distribution)) {
    let sum = 0;
    let total = 0;
    for (const entry of provider.distribution.map(asObject)) {
      const weight = Number(entry.weight ?? 1);
      sum += average(entry.data) * weight;
      total += weight;
    }
    return total > 0 ? sum / total : 0;
  }
  const range = provider.value === undefined ? provider : asObject(provider.value);
  if (range.min_inclusive !== undefined) return (Number(range.min_inclusive) + Number(range.max_inclusive)) / 2;
  if (provider.source !== undefined) return average(provider.source);
  return Number(provider.value ?? 0) || 0;
}

/** How often a placement tries per chunk. */
function attempts(placement: Json): number {
  if (!Array.isArray(placement)) return 1;
  let count = 1;
  for (const modifier of placement.map(asObject)) {
    switch (withoutNamespace(modifier.type)) {
      case 'count':
      case 'count_on_every_layer': count *= average(modifier.count); break;
      case 'rarity_filter': count /= Math.max(1, Number(modifier.chance)); break;
      case 'noise_threshold_count': count *= (Number(modifier.below_noise) + Number(modifier.above_noise)) / 2; break;
      case 'noise_based_count': count *= Number(modifier.noise_to_count_ratio) / 4; break;
    }
  }
  return count;
}

/** The first block named anywhere in a block state provider. */
function providedBlock(json: Json): string | undefined {
  if (Array.isArray(json)) {
    for (const item of json) {
      const found = providedBlock(item);
      if (found) return found;
    }
    return undefined;
  }
  const object = asObject(json);
  if (typeof object.Name === 'string') return blockName(object);
  for (const value of Object.values(object)) {
    const found = providedBlock(value);
    if (found) return found;
  }
  return undefined;
}

const SHAPES: Record<string, TreeShape> = {
  spruce_foliage_placer: 'conifer',
  pine_foliage_placer: 'conifer',
  mega_pine_foliage_placer: 'giantConifer',
  acacia_foliage_placer: 'umbrella',
  dark_oak_foliage_placer: 'dark',
  cherry_foliage_placer: 'cherry',
};

function describeTree(json: Json): Omit<TreeKind, 'weight'> | null {
  const config = asObject(json);
  const log = providedBlock(config.trunk_provider);
  const leaves = providedBlock(config.foliage_provider);
  if (!log || !leaves) return null;
  const trunk = asObject(config.trunk_placer);
  const foliage = asObject(config.foliage_placer);
  const minHeight = Math.max(1, Math.min(24, Number(trunk.base_height ?? 5)));
  const extra = Number(trunk.height_rand_a ?? 0) + Number(trunk.height_rand_b ?? 0);
  const isWide = /^(giant|mega_jungle|dark_oak)/.test(withoutNamespace(trunk.type));
  const shape = SHAPES[withoutNamespace(foliage.type)] ?? 'round';
  return {
    log,
    leaves,
    shape,
    radius: shape === 'umbrella' || shape === 'cherry' || shape === 'dark' ? 3 : Math.max(1, Math.min(4, Math.round(average(foliage.radius)) || 2)),
    minHeight,
    maxHeight: Math.min(30, minHeight + extra),
    trunkWidth: isWide ? 2 : 1,
  };
}

/** Trees of a feature given by id or inline, with their weights adding up to at most `weight`. */
function treesOf(feature: Json, registries: Registries, weight: number, nesting = 0): Weighted[] {
  if (nesting > 8 || weight <= 0) return [];
  const deeper = (child: Json, share: number) => treesOf(child, registries, share, nesting + 1);
  if (typeof feature === 'string') {
    const id = withNamespace(feature);
    const json = registries.placed_feature[id] ?? registries.configured_feature[id];
    return json === undefined ? [] : deeper(json, weight);
  }
  const object = asObject(feature);
  if (object.feature !== undefined) { // a placed feature
    const id = typeof object.feature === 'string' ? registries.configured_feature[withNamespace(object.feature)] : object.feature;
    return deeper(id, weight * attempts(object.placement));
  }
  const config = asObject(object.config);
  switch (withoutNamespace(object.type)) {
    case 'tree': {
      const tree = describeTree(config);
      return tree ? [{ ...tree, weight }] : [];
    }
    case 'huge_fungus': {
      const log = blockName(config.stem_state);
      const leaves = blockName(config.hat_state);
      return [{ log, leaves, shape: 'round', radius: 2, minHeight: 5, maxHeight: 9, trunkWidth: 1, weight }];
    }
    case 'random_selector': {
      let rest = weight;
      const trees: Weighted[] = [];
      for (const entry of (Array.isArray(config.features) ? config.features : []).map(asObject)) {
        const share = rest * Number(entry.chance ?? 0);
        trees.push(...deeper(entry.feature, share));
        rest -= share;
      }
      return [...trees, ...deeper(config.default, rest)];
    }
    case 'weighted_random_selector': {
      const entries = (Array.isArray(config.features) ? config.features : []).map(asObject);
      const total = entries.reduce((sum, entry) => sum + Number(entry.weight ?? 1), 0);
      return entries.flatMap(entry => deeper(entry.data, (weight * Number(entry.weight ?? 1)) / total));
    }
    case 'simple_random_selector': {
      const features = Array.isArray(config.features) ? config.features : [];
      return features.flatMap(child => deeper(child, weight / features.length));
    }
    case 'random_boolean_selector':
      return [...deeper(config.feature_true, weight / 2), ...deeper(config.feature_false, weight / 2)];
    default: return [];
  }
}

export function forestOf(biome: Json, registries: Registries): Forest {
  const { features } = asObject(biome);
  const trees = (Array.isArray(features) ? features : []).flat()
    .flatMap(feature => treesOf(feature, registries, 1))
    .filter(tree => tree.weight > 0.005);
  const perChunk = trees.reduce((sum, tree) => sum + tree.weight, 0);
  // The most common kinds are enough, and keep the number of textures low.
  const kinds = trees.sort((a, b) => b.weight - a.weight).slice(0, 5);
  return { kinds, perChunk: Math.min(14, perChunk) };
}
