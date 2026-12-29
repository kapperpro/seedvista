/** Minecraft's own files, from Mojang. */
import type { Json } from '../worldgen/types.ts';
import { VERSIONS, type VersionId } from '../worldgen/versions.ts';
import { readBiomeLayouts } from './biomeLayouts.ts';
import { Jar } from './Jar.ts';

const jars = new Map<VersionId, Jar>();

export function minecraftJar(version: VersionId): Jar {
  let jar = jars.get(version);
  if (!jar) {
    const { url, size } = VERSIONS.find(({ id }) => id === version)!.jar;
    jars.set(version, (jar = new Jar(url, size)));
  }
  return jar;
}

/** Biome sources of the overworld and the nether. */
export async function loadBiomeLayouts(version: VersionId): Promise<{ overworld: Json; nether: Json }> {
  const { classes } = VERSIONS.find(({ id }) => id === version)!;
  const jar = minecraftJar(version);
  const [overworld, nether, list] = await Promise.all([classes.overworld, classes.nether, classes.biomes].map(async name => {
    const bytes = await jar.read(`${name}.class`);
    if (!bytes) throw new Error(`Minecraft ${version} has no file ${name}.class`);
    return bytes;
  }));
  try {
    return readBiomeLayouts(overworld, nether, list);
  } catch (error) {
    throw new Error(`Could not read the biome layout of Minecraft ${version}: ${(error as Error).message}`);
  }
}
