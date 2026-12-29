import { loadBiomeLayouts, minecraftJar } from '../mojang/minecraft.ts';
import { categoryOf, fromModern } from './modernFormat.ts';
import { asObject, emptyRegistries, withoutNamespace, type Json, type Registries } from './types.ts';
import type { VersionId } from './versions.ts';

const FILE_PATTERN =
  /^data\/minecraft\/(?:worldgen\/(noise|noise_settings|density_function|biome|placed_feature|configured_feature|configured_carver|feature|carver|material_rule|material_condition)|(dimension_type))\/(.+)\.json$/;
/** Holds the dimensions of a default world. */
const PRESET = 'data/minecraft/worldgen/world_preset/normal.json';

/** Minecraft's own worldgen data, read from its file on Mojang's servers. */
export async function loadVanilla(
  version: VersionId, onProgress: (done: number, total: number) => void,
): Promise<Registries> {
  const jar = minecraftJar(version);
  const registries = emptyRegistries();
  const readJson = async (path: string): Promise<Json> => {
    const bytes = await jar.read(path);
    if (!bytes) throw new Error(`Minecraft ${version} has no file ${path}`);
    return JSON.parse(new TextDecoder().decode(bytes));
  };

  const files = (await jar.list()).flatMap(path => {
    const match = FILE_PATTERN.exec(path);
    return match ? [{ path, category: categoryOf(match[1] ?? match[2]), id: `minecraft:${match[3]}` }] : [];
  }).sort((a, b) => (a.path < b.path ? -1 : 1));
  // Fixes the order, whichever arrives first.
  for (const { category, id } of files) registries[category][id] = undefined;
  let done = 0;
  const [preset, layouts] = await Promise.all([
    readJson(PRESET),
    loadBiomeLayouts(version),
    ...files.map(async ({ path, category, id }) => {
      registries[category][id] = fromModern(category, await readJson(path));
      done += 1;
      if (done % 50 === 0 || done === files.length) onProgress(done, files.length);
    }),
  ]);

  for (const [id, dimension] of Object.entries(asObject(asObject(preset).dimensions))) {
    const generator = asObject(asObject(dimension).generator);
    const { preset: layout } = asObject(generator.biome_source);
    if (withoutNamespace(layout) === 'overworld') generator.biome_source = layouts.overworld;
    if (withoutNamespace(layout) === 'nether') generator.biome_source = layouts.nether;
    registries.dimension[id] = dimension;
  }
  return registries;
}
