import { asObject, blockName, withNamespace, withoutNamespace, type DimensionConfig, type Json, type JsonObject, type Registries } from './types.ts';

const VANILLA_ORDER = ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end'];

/** Density function types that can be evaluated. */
const KNOWN_TYPES = new Set(
  `abs add beardifier blend_alpha blend_density blend_offset cache_2d cache_all_in_cell cache_once clamp constant cube
  end_islands find_top_surface flat_cache half_negative interpolated interval_select invert max min mul noise old_blended_noise quarter_negative range_choice
  shift shift_a shift_b shifted_noise spline square squeeze weird_scaled_sampler y_clamped_gradient`.split(/\s+/),
);

export function listDimensions(registries: Registries): string[] {
  const rank = (id: string) => VANILLA_ORDER.indexOf(id) + 1 || VANILLA_ORDER.length + 1;
  return Object.keys(registries.dimension).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * Collects unknown function types in `json` and the density functions it refers to.
 * deepslate silently treats those as 0, so the UI warns about them.
 */
function findUnknownTypes(json: Json, functions: Record<string, Json>): string[] {
  const unknown = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: Json) => {
    if (typeof node === 'string') {
      const id = withNamespace(node);
      if (id in functions && !visited.has(id)) {
        visited.add(id);
        visit(functions[id]);
      }
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (typeof node === 'object' && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        if (key === 'type') {
          if (typeof child === 'string' && !KNOWN_TYPES.has(withoutNamespace(child))) unknown.add(child);
        } else if (key !== 'noise') {
          visit(child); // "noise" holds noise ids, not density functions
        }
      }
    }
  };
  visit(json);
  return [...unknown];
}

/** Biome sources may name a preset; those are the biome layouts of the vanilla dimensions. */
function resolveBiomeSource(json: Json, vanilla: Registries): Json {
  const source = asObject(json);
  if (typeof source.preset !== 'string') return json;
  const dimension = withoutNamespace(source.preset) === 'nether' ? 'minecraft:the_nether' : 'minecraft:overworld';
  return asObject(asObject(vanilla.dimension[dimension]).generator).biome_source;
}

/** Replaces `interval_select`, which deepslate does not know, by nested `range_choice`. */
function withoutIntervals(json: Json): Json {
  if (Array.isArray(json)) return json.map(withoutIntervals);
  if (typeof json !== 'object' || json === null) return json;
  const node = Object.fromEntries(Object.entries(json).map(([key, child]) => [key, withoutIntervals(child)]));
  if (withoutNamespace(node.type) !== 'interval_select') return node;
  const functions = node.functions as Json[];
  const thresholds = node.thresholds as number[];
  return functions.slice(0, -1).reduceRight((rest: Json, choice, index) => ({
    type: 'minecraft:range_choice',
    input: node.input,
    min_inclusive: -1e9,
    max_exclusive: thresholds[index],
    when_in_range: choice,
    when_out_of_range: rest,
  }), functions[functions.length - 1]);
}

/** A density that is positive below Minecraft's estimate of the surface. */
function preliminaryDensity(router: JsonObject, functions: Record<string, Json>): Json {
  // Newer versions give a height instead of a density, but it comes from searching through one.
  let node = router.preliminary_surface_level;
  for (let i = 0; i < 16 && node !== undefined; i += 1) {
    if (typeof node === 'string') {
      node = functions[withNamespace(node)];
      continue;
    }
    const { type, density, argument } = asObject(node);
    if (withoutNamespace(type) === 'find_top_surface') return density;
    node = argument;
  }
  return { type: 'minecraft:add', argument1: -0.390625, argument2: router.initial_density_without_jaggedness ?? 0 };
}

const convertedFunctions = new WeakMap<Record<string, Json>, Record<string, Json>>();

/** Resolves a dimension to the generator input, following references to noise settings and dimension type. */
export function resolveDimension(registries: Registries, id: string, vanilla: Registries): DimensionConfig {
  const dimension = asObject(registries.dimension[id]);
  const generator = asObject(dimension.generator);
  const generatorType = withoutNamespace(generator.type);
  if (generatorType !== 'noise') {
    throw new Error(`${id} uses the "${generatorType || 'unknown'}" generator. Only noise terrain can be shown.`);
  }

  const settingsRef = generator.settings;
  const settingsJson = typeof settingsRef === 'string'
    ? registries.noise_settings[withNamespace(settingsRef)]
    : settingsRef;
  if (settingsJson === undefined) throw new Error(`${id} refers to missing noise settings: ${settingsRef}`);
  const settings = asObject(settingsJson);

  const type = asObject(
    typeof dimension.type === 'string' ? registries.dimension_type[withNamespace(dimension.type)] : dimension.type,
  );

  // The dimension's build limits clip the range covered by the noise settings.
  const noise = asObject(settings.noise);
  const noiseMin = Number(noise.min_y ?? 0);
  const noiseMax = noiseMin + Number(noise.height ?? 256);
  const typeMin = Number(type.min_y ?? noiseMin);
  const typeMax = typeMin + Number(type.height ?? noiseMax - typeMin);
  const minY = Math.max(noiseMin, typeMin);
  const height = Math.max(0, Math.min(noiseMax, typeMax) - minY);

  let densityFunctions = convertedFunctions.get(registries.density_function);
  if (!densityFunctions) {
    densityFunctions = withoutIntervals(registries.density_function) as Record<string, Json>;
    convertedFunctions.set(registries.density_function, densityFunctions);
  }
  const router = asObject(withoutIntervals(settings.noise_router));
  const finalDensity = router.final_density ?? 0;
  const fluidName = withoutNamespace(asObject(settings.default_fluid).Name);

  return {
    id,
    noise: registries.noise,
    densityFunctions,
    settings: {
      noise: { ...noise, min_y: minY, height },
      default_block: settings.default_block,
      default_fluid: settings.default_fluid,
      sea_level: settings.sea_level,
      legacy_random_source: settings.legacy_random_source,
      noise_router: {
        final_density: finalDensity,
        // Not what deepslate expects here, but it only passes this on.
        preliminary_surface_level: preliminaryDensity(router, densityFunctions),
        temperature: router.temperature,
        vegetation: router.vegetation,
        continents: router.continents,
        erosion: router.erosion,
        depth: router.depth,
        ridges: router.ridges,
      },
    },
    surfaceRule: settings.surface_rule,
    defaultBlock: blockName(settings.default_block),
    biomeSource: resolveBiomeSource(generator.biome_source, vanilla),
    carvers: registries.configured_carver,
    minY,
    height,
    seaLevel: Number(settings.sea_level ?? 63),
    fluid: fluidName === 'lava' ? 'lava' : fluidName === 'air' || fluidName === '' ? 'none' : 'water',
    hasCeiling: type.has_ceiling === true,
    warnings: findUnknownTypes(finalDensity, densityFunctions).map(
      name => `Density function type "${name}" is not supported and counts as 0 here, so terrain will differ.`,
    ),
  };
}
