import {
  DensityFunction,
  Identifier,
  LegacyRandom,
  NoiseGeneratorSettings,
  NoiseParameters,
  NoiseSettings,
  NormalNoise,
  RandomState,
  WorldgenRegistries,
  XoroshiroRandom,
  type Registry,
} from 'deepslate/worldgen';
import { climateFunctions } from './biomes.ts';
import { SurfaceFinder } from './SurfaceFinder.ts';
import { asObject, type DimensionConfig, type Json } from './types.ts';

/** The climate of the nether keeps its old seeds, which deepslate only knows by the names used before 26.2. */
const NETHER_CLIMATE: Record<string, bigint> = { 'minecraft:nether/temperature': 0n, 'minecraft:nether/vegetation': 1n };

/**
 * With `legacy_random_source` vanilla still seeds each octave by name, only from the legacy random. deepslate switches
 * to the old sequential seeding whenever the random is not a XoroshiroRandom, so present the legacy one as such.
 */
RandomState.prototype.getOrCreateNoise = function getOrCreateNoise(this: unknown, id: Identifier): NormalNoise {
  const state = this as { noiseCache: Map<string, NormalNoise>; random: RandomState['random']; seed: bigint };
  const key = id.toString();
  let noise = state.noiseCache.get(key);
  if (!noise) {
    let random = state.random.fromHashOf(key);
    if (random instanceof LegacyRandom && key in NETHER_CLIMATE) {
      random = new LegacyRandom(state.seed + NETHER_CLIMATE[key]);
    } else if (random instanceof LegacyRandom) {
      const legacy = random;
      random = Object.create(XoroshiroRandom.prototype, {
        forkPositional: { value: () => legacy.forkPositional() },
      }) as XoroshiroRandom;
    }
    noise = new NormalNoise(random, WorldgenRegistries.NOISE.getOrThrow(id));
    state.noiseCache.set(key, noise);
  }
  return noise;
};

/** What caves are made of, and values that leave them out. */
const CAVES: Record<string, number> = { entrances: 1, spaghetti_2d: 1, spaghetti_roughness_function: 0, pillars: 0, noodle: 64 };
const CAVE_NOISES = /^minecraft:cave_(layer|cheese)$/;

/** The same world without caves, which are hard to see from afar: for computers whose graphics card cannot help. */
export function withoutCaves(config: DimensionConfig): DimensionConfig {
  const visit = (json: Json): Json => {
    if (Array.isArray(json)) return json.map(visit);
    if (typeof json !== 'object' || json === null) return json;
    const { type, noise } = asObject(json);
    if (type === 'minecraft:noise' && typeof noise === 'string' && CAVE_NOISES.test(noise)) return 1;
    return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, visit(value as Json)]));
  };
  const functions = { ...config.densityFunctions };
  for (const [name, value] of Object.entries(CAVES)) {
    const id = `minecraft:overworld/caves/${name}`;
    if (id in functions) functions[id] = value;
  }
  return { ...config, densityFunctions: functions, settings: visit(config.settings) as DimensionConfig['settings'] };
}

export interface Generator {
  surface: SurfaceFinder;
  /** Finds Minecraft's rough estimate of the surface. */
  preliminary: SurfaceFinder;
  cellWidth: number;
  cellHeight: number;
  randomState: RandomState;
}

function fillRegistry<T>(registry: Registry<T>, entries: Record<string, Json>, parse: (json: Json) => T) {
  registry.clear();
  for (const [id, json] of Object.entries(entries)) {
    // Function values are resolved lazily by deepslate, so unused broken entries do no harm.
    registry.register(Identifier.parse(id), (() => parse(json)) as unknown as T);
  }
}

export function createGenerator(config: DimensionConfig, seed: bigint): Generator {
  fillRegistry(WorldgenRegistries.NOISE, config.noise, NoiseParameters.fromJson);
  fillRegistry(WorldgenRegistries.DENSITY_FUNCTION, config.densityFunctions, json => DensityFunction.fromJson(json));
  const settings = NoiseGeneratorSettings.fromJson(config.settings);
  const randomState = new RandomState(settings, seed);
  const { router } = randomState;
  const cellHeight = NoiseSettings.cellHeight(settings.noise);
  const options = {
    minY: config.minY,
    height: config.height,
    cellWidth: NoiseSettings.cellWidth(settings.noise),
    cellHeight,
  };
  return {
    surface: new SurfaceFinder(router.finalDensity, { ...options, hasCeiling: config.hasCeiling, climate: climateFunctions(randomState) }),
    preliminary: new SurfaceFinder(
      // Evaluating it like terrain, at cell corners only, is much faster.
      new DensityFunction.Interpolated(router.preliminarySurfaceLevel),
      { ...options, hasCeiling: false },
    ),
    cellWidth: options.cellWidth,
    cellHeight,
    randomState,
  };
}
