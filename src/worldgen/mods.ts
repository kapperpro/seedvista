import JSZip from 'jszip';
import { asObject } from './types.ts';
import { accepts, VERSIONS, type VersionId } from './versions.ts';

export interface ModInfo {
  name: string | null;
  /** Fabric, Quilt, Forge, NeoForge. Some files are for several. */
  loaders: string[];
  /** The supported Minecraft version that suits it best, if one does. */
  version: VersionId | null;
  /** The Minecraft versions it asks for, any of which will do. */
  requirements: string[];
  /** A library it places biomes with, which is program code. */
  biomeLibrary: string | null;
  /** Other mods packed into the same file. */
  libraries: JSZip[];
}

const BIOME_LIBRARIES: Record<string, string> = { terrablender: 'TerraBlender', biolith: 'Biolith' };

/** The first Minecraft version mentioned, such as in "~1.21.1" or "[1.20.1,1.21)". */
function versionIn(requirement: unknown): VersionId | null {
  const found = /\d+\.\d+(?:\.\d+)?/.exec(JSON.stringify(requirement) ?? '')?.[0];
  return found === undefined ? null : VERSIONS.find(({ id }) => id === found)?.id ?? null;
}

/** Reads what a mod file says about itself. Null if it is no mod. */
export async function readModInfo(zip: JSZip): Promise<ModInfo | null> {
  const info: ModInfo = { name: null, loaders: [], version: null, requirements: [], biomeLibrary: null, libraries: [] };
  const read = async (path: string) => (await zip.file(path)?.async('string')) ?? null;

  for (const [path, loader] of [['META-INF/neoforge.mods.toml', 'NeoForge'], ['META-INF/mods.toml', 'Forge']]) {
    const toml = await read(path);
    if (toml === null) continue;
    info.loaders.push(loader);
    info.name ??= /^\s*displayName\s*=\s*["']([^"'\n]+)["']/m.exec(toml)?.[1] ?? null;
    const requirement = toml.split('[[').find(section => /^\s*modId\s*=\s*["']minecraft["']/m.test(section));
    const range = /versionRange\s*=\s*["']([^"']*)["']/.exec(requirement ?? '')?.[1];
    if (range) info.requirements.push(range);
    info.version ??= versionIn(range);
    for (const [id, library] of Object.entries(BIOME_LIBRARIES)) {
      if (new RegExp(`^\\s*modId\\s*=\\s*["']${id}["']`, 'm').test(toml.slice(Math.max(0, toml.indexOf('[[dependencies'))))) info.biomeLibrary = library;
    }
  }
  for (const [path, loader] of [['fabric.mod.json', 'Fabric'], ['quilt.mod.json', 'Quilt']]) {
    const text = await read(path);
    if (text === null) continue;
    info.loaders.push(loader);
    try {
      const json = asObject(JSON.parse(text));
      if (typeof json.name === 'string') info.name ??= json.name;
      const { minecraft, ...depends } = asObject(json.depends);
      info.requirements.push(...[minecraft].flat().filter(range => typeof range === 'string'));
      info.version ??= versionIn(minecraft);
      for (const [id, library] of Object.entries(BIOME_LIBRARIES)) if (id in depends) info.biomeLibrary = library;
    } catch {
      // Such files may contain raw line breaks, which is no reason to reject the mod.
    }
  }
  if (info.loaders.length === 0) return null;
  // Of several that fit, an older one is more likely to be what the mod was made for.
  info.version ??= [...VERSIONS].reverse().find(({ id }) => info.requirements.some(range => accepts(range, id)))?.id ?? null;

  for (const path of Object.keys(zip.files)) {
    if (!/^META-INF\/(?:jars|jarjar)\/.+\.jar$/.test(path)) continue;
    try {
      info.libraries.push(await JSZip.loadAsync(await zip.files[path].async('arraybuffer')));
    } catch {
      // An unreadable library only matters if it had terrain, which then goes missing like any other.
    }
  }
  return info;
}
