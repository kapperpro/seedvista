import { listBiomes } from './biomes.ts';
import { findDifferences } from './checks.ts';
import { cellsOf, lastBlock, resolveRule } from './modernFormat.ts';
import { asObject, blockName, withNamespace, withoutNamespace, type DimensionConfig, type Json, type JsonObject, type Registries } from './types.ts';
import { excludesClimateMax, type VersionId } from './versions.ts';

const VANILLA_ORDER = ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end'];

export function listDimensions(registries: Registries): string[] {
  const rank = (id: string) => VANILLA_ORDER.indexOf(id) + 1 || VANILLA_ORDER.length + 1;
  return Object.keys(registries.dimension).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const PRESETS: Record<string, string> = { 'minecraft:nether': 'minecraft:the_nether', 'minecraft:overworld': 'minecraft:overworld' };

/** Biome sources may name a preset; those are the biome layouts of the vanilla dimensions, which packs can give other names. */
function resolveBiomeSource(json: Json, registries: Registries, vanilla: Registries): Json {
  const source = asObject(json);
  if (typeof source.preset !== 'string') return json;
  const id = withNamespace(source.preset);
  const layout = asObject(registries.multi_noise_biome_source_parameter_list[id]).preset;
  const dimension = PRESETS[typeof layout === 'string' ? withNamespace(layout) : id];
  if (!dimension) throw new Error(`The biome layout "${source.preset}" is missing, or made by program code, which only Minecraft can run.`);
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

/** How large the cells are that terrain is interpolated in: since 26.3 its functions say that, and not the settings. */
function cellSize(density: Json, noise: JsonObject, functions: Record<string, Json>): { size: JsonObject; warnings: string[] } {
  if (noise.size_horizontal !== undefined) return { size: {}, warnings: [] };
  const cells = cellsOf(density, functions);
  const [xz, y] = cells[0]?.cell ?? [4, 8];
  const toSize = (blocks: number) => Math.min(4, Math.max(1, Math.round(blocks / 4) || 1));
  const size = { size_horizontal: toSize(xz), size_vertical: toSize(y) };
  const fits = cells.every(({ cell, isRough }) => !isRough && cell[0] === size.size_horizontal * 4 && cell[1] === size.size_vertical * 4);
  return { size, warnings: fits ? [] : ['Terrain is only roughly right: it is smoothed in several ways at once, of which one is used for all.'] };
}

const convertedFunctions = new WeakMap<Record<string, Json>, Record<string, Json>>();

/** Resolves a dimension to the generator input, following references to noise settings and dimension type. */
export function resolveDimension(registries: Registries, id: string, vanilla: Registries, version: VersionId): DimensionConfig {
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

  const typeJson = typeof dimension.type === 'string' ? registries.dimension_type[withNamespace(dimension.type)] : dimension.type;
  if (typeJson === undefined) throw new Error(`${id} refers to a missing dimension type: ${dimension.type}`);
  const type = asObject(typeJson);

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
  const preliminary = preliminaryDensity(router, densityFunctions);
  const biomeSource = resolveBiomeSource(generator.biome_source, registries, vanilla);
  const { size, warnings: cellWarnings } = cellSize(router.final_density, noise, densityFunctions);
  // Settings that hold the function itself are easier to leave caves out of.
  if (typeof router.final_density === 'string') router.final_density = densityFunctions[withNamespace(router.final_density)] ?? router.final_density;
  const surfaceRule = settings.surface_rule === undefined ? undefined : resolveRule(settings.surface_rule, registries);
  const mainBlock = settings.default_block ?? lastBlock(surfaceRule);
  const defaultBlock = mainBlock ?? { Name: 'minecraft:stone' };
  const { final_density, temperature, vegetation, continents, erosion, depth, ridges } = router;
  // Only some ways of placing biomes ask for the climate.
  const usesClimate = withoutNamespace(asObject(biomeSource).type) === 'multi_noise';
  const climate = usesClimate ? { temperature, vegetation, continents, erosion, depth, ridges } : { erosion };
  // Minecraft leaves air wherever no rule places a block.
  const blockWarnings = mainBlock === undefined ? ['Stone is shown where the rules for blocks may place nothing, which would leave holes in Minecraft.'] : [];
  const warnings = [...cellWarnings, ...blockWarnings, ...findDifferences({
    functions: { 'the shape of the terrain': final_density, 'the rough surface': preliminary, ...climate },
    surfaceRule,
    biomeSource,
    defaultFluid: settings.default_fluid,
    biomes: listBiomes(biomeSource),
  }, { ...registries, density_function: densityFunctions })];
  const fluidName = withoutNamespace(asObject(settings.default_fluid).Name);

  return {
    id,
    noise: registries.noise,
    densityFunctions,
    settings: {
      noise: { ...noise, ...size, min_y: minY, height },
      default_block: defaultBlock,
      default_fluid: settings.default_fluid,
      sea_level: settings.sea_level,
      legacy_random_source: settings.legacy_random_source,
      noise_router: {
        final_density,
        // Not what deepslate expects here, but it only passes this on.
        preliminary_surface_level: preliminary,
        temperature,
        vegetation,
        continents,
        erosion,
        depth,
        ridges,
      },
    },
    surfaceRule,
    defaultBlock: blockName(defaultBlock),
    // Not from Minecraft's files, but how its program reads them.
    biomeSource: usesClimate && excludesClimateMax(version) ? { ...asObject(biomeSource), excludes_max: true } : biomeSource,
    carvers: registries.configured_carver,
    minY,
    height,
    seaLevel: Number(settings.sea_level ?? 63),
    fluid: fluidName === 'lava' ? 'lava' : fluidName === 'air' || fluidName === '' ? 'none' : 'water',
    hasCeiling: type.has_ceiling === true,
    warnings,
  };
}
