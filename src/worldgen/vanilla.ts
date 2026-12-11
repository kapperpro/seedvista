import { asObject, emptyRegistries, type Category, type Json, type Registries } from './types.ts';
import type { VersionId } from './versions.ts';

// jsDelivr serves tags with immutable caching, so only the first visit downloads anything.
const MIRRORS = [
  'https://cdn.jsdelivr.net/gh/misode/mcmeta@',
  'https://raw.githubusercontent.com/misode/mcmeta/',
];

/** Registries read from the summary branch, which has a single file for each. */
const SUMMARIZED = ['noise', 'noise_settings', 'density_function', 'biome', 'placed_feature', 'configured_feature', 'configured_carver'] as const;

const FILES: Partial<Record<Category, string[]>> = {
  dimension: ['overworld', 'the_end', 'the_nether'],
  dimension_type: ['overworld', 'overworld_caves', 'the_end', 'the_nether'],
};

/** Newer versions only name the presets, which this version's data still spells out. */
const PRESET_VERSION = '1.21.4';

/** The biomes of the overworld of 26.2, as Minecraft itself reports them: for each, its number and the ranges of its climate. */
async function loadOverworldBiomes(): Promise<Json> {
  const { default: { biomes, rows } } = await import('./overworld-26.2.json');
  const names = ['temperature', 'humidity', 'continentalness', 'erosion', 'depth', 'weirdness'];
  const width = names.length * 2 + 2;
  return {
    type: 'minecraft:multi_noise',
    biomes: Array.from({ length: rows.length / width }, (_, row) => {
      const at = row * width;
      const parameters: Record<string, Json> = { offset: rows[at + width - 1] };
      names.forEach((name, i) => { parameters[name] = [rows[at + 1 + i * 2], rows[at + 2 + i * 2]]; });
      return { biome: biomes[rows[at]], parameters };
    }),
  };
}

async function fetchJson(path: string): Promise<Json> {
  let lastError: unknown;
  for (const base of MIRRORS) {
    try {
      const response = await fetch(`${base}${path}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Could not download ${path} (${lastError instanceof Error ? lastError.message : lastError})`);
}

export async function loadVanilla(
  version: VersionId, onProgress: (done: number, total: number) => void,
): Promise<Registries> {
  const registries = emptyRegistries();
  let done = 0;
  const jobs: { path: string; store: (json: Json) => void }[] = [];
  for (const category of SUMMARIZED) {
    jobs.push({
      path: `${version}-summary/data/worldgen/${category}/data.min.json`,
      store: json => {
        for (const [name, value] of Object.entries(asObject(json))) registries[category][`minecraft:${name}`] = value;
      },
    });
  }
  for (const [category, names] of Object.entries(FILES)) {
    for (const name of names) {
      jobs.push({
        path: `${version}-data/data/minecraft/${category}/${name}.json`,
        store: json => {
          registries[category as Category][`minecraft:${name}`] = json;
        },
      });
    }
  }
  await Promise.all(jobs.map(async ({ path, store }) => {
    store(await fetchJson(path));
    onProgress(++done, jobs.length);
  }));

  await Promise.all(Object.entries(registries.dimension).map(async ([id, json]) => {
    const generator = asObject(asObject(json).generator);
    const source = asObject(generator.biome_source);
    if (typeof source.preset !== 'string') return;
    if (version === '26.2' && id === 'minecraft:overworld') {
      generator.biome_source = await loadOverworldBiomes();
      return;
    }
    const full = await fetchJson(`${PRESET_VERSION}-data/data/minecraft/dimension/${id.slice('minecraft:'.length)}.json`);
    generator.biome_source = asObject(asObject(full).generator).biome_source;
  }));
  return registries;
}
