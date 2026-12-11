import JSZip from 'jszip';
import { asObject, CATEGORIES, emptyRegistries, withNamespace, type Category, type Json, type JsonObject, type Registries } from './types.ts';
import { readModInfo, type ModInfo } from './mods.ts';
import { closestVersion, packFormatOf, type VersionId } from './versions.ts';

/** A pack file, whose contents can depend on the Minecraft version. */
export interface PackFile {
  id: string;
  /** The supported Minecraft version closest to the one its terrain was made for, if it says so. */
  madeFor: VersionId | null;
  file: File;
  isMod: boolean;
  /** Whether a mod makes terrain with program code, which Minecraft has to run. */
  needsCode: boolean;
  forVersion(version: VersionId): Datapack;
}

export interface Datapack {
  id: string;
  name: string;
  madeFor: VersionId | null;
  /** What mod loaders the file is for, if it is a mod. */
  loaders: string[];
  registries: Registries;
  filters: { namespace?: RegExp; path?: RegExp }[];
  /** Textures, models and names, by path. */
  assets: Map<string, JSZip.JSZipObject>;
  /** Terrain files. */
  fileCount: number;
  warnings: string[];
  /** Problems that go away when Minecraft runs the mod. */
  codeWarnings: string[];
}

/** The pack itself or one of its overlays. */
interface Layer {
  applies: (packFormat: number) => boolean;
  registries: Registries;
  assets: Map<string, JSZip.JSZipObject>;
  fileCount: number;
}

const ASSET_PATTERN = /^assets\/[^/]+\/(textures\/.+\.png|(blockstates|models)\/.+\.json|lang\/en_us\.json)$/;

const FILE_PATTERN =
  /^data\/([^/]+)\/(?:worldgen\/(noise|noise_settings|density_function|biome|placed_feature|configured_feature|configured_carver|world_preset)|(dimension|dimension_type))\/(.+)\.json$/;

function isObject(value: Json): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function major(value: Json): number | undefined {
  const number = Array.isArray(value) ? value[0] : value;
  return typeof number === 'number' ? number : undefined;
}

/** The pack format a pack was made for; packs often claim to support far more than that. */
function formatOf(pack: JsonObject): number | undefined {
  return major(pack.pack_format) ?? major(pack.max_format) ?? major(pack.min_format);
}

/** Handles `48`, `[42, 48]`, `{min_inclusive, max_inclusive}` and the newer `min_format`/`max_format` fields. */
function overlayApplies(entry: JsonObject, packFormat: number): boolean {
  const formats = entry.formats;
  let min: number | undefined;
  let max: number | undefined;
  if (typeof formats === 'number') {
    min = max = formats;
  } else if (Array.isArray(formats)) {
    [min, max] = [major(formats[0]), major(formats[1])];
  } else if (isObject(formats)) {
    [min, max] = [major(formats.min_inclusive), major(formats.max_inclusive)];
  } else {
    [min, max] = [major(entry.min_format), major(entry.max_format)];
  }
  return min !== undefined && packFormat >= min && packFormat <= (max ?? Infinity);
}

function toRegExp(pattern: Json): RegExp | undefined {
  return typeof pattern === 'string' ? new RegExp(`^(?:${pattern})$`) : undefined;
}

export async function readDatapack(file: File): Promise<PackFile> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error(`${file.name} is not a readable .zip or .jar file`);
  }
  const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir);

  // The pack may sit inside a folder of the zip.
  const found = paths
    .flatMap(path => {
      const match = /^(.*?)(?:pack\.mcmeta$|(?:data|assets)\/[^/]+\/)/.exec(path);
      return match && (match[1] === '' || match[1].endsWith('/')) ? [match[1]] : [];
    })
    .sort((a, b) => a.length - b.length)[0];
  const isCode = paths.some(path => path.endsWith('.class'));
  if (found === undefined && !isCode) throw new Error(`${file.name} has no pack.mcmeta, data or assets folder`);
  const root = found ?? '';

  const mod: ModInfo | null = isCode ? await readModInfo(zip) : null;
  const id = crypto.randomUUID();
  const name = mod?.name ?? file.name.replace(/\.(zip|jar)$/i, '');
  const filters: Datapack['filters'] = [];
  const warnings: string[] = [];
  const codeWarnings: string[] = [];
  let format: number | undefined;

  const readJson = async (path: string, from = zip): Promise<Json> => {
    try {
      const text = await from.files[path].async('string');
      return JSON.parse(text.replace(/^﻿/, ''));
    } catch {
      warnings.push(`Skipped ${path.slice(root.length)}: invalid JSON`);
      return undefined;
    }
  };

  const overlays: { directory: string; applies: Layer['applies'] }[] = [];
  if (zip.files[`${root}pack.mcmeta`]) {
    const meta = await readJson(`${root}pack.mcmeta`);
    if (isObject(meta)) {
      if (isObject(meta.pack)) format = formatOf(meta.pack);
      if (isObject(meta.overlays) && Array.isArray(meta.overlays.entries)) {
        for (const entry of meta.overlays.entries) {
          if (isObject(entry) && typeof entry.directory === 'string') {
            overlays.push({
              directory: `${entry.directory}/`,
              applies: packFormat => overlayApplies(entry, packFormat),
            });
          }
        }
      }
      if (isObject(meta.filter) && Array.isArray(meta.filter.block)) {
        for (const block of meta.filter.block) {
          if (!isObject(block)) continue;
          try {
            filters.push({ namespace: toRegExp(block.namespace), path: toRegExp(block.path) });
          } catch {
            warnings.push('Skipped an invalid filter in pack.mcmeta');
          }
        }
      }
    }
  }

  const layers: Layer[] = [];
  /** Terrain generators made of program code. */
  const ownGenerators = new Set<string>();
  const addLayer = async (from: JSZip, prefix: string, applies: Layer['applies'] = () => true) => {
    const layer: Layer = { applies, registries: emptyRegistries(), assets: new Map(), fileCount: 0 };
    layers.push(layer);
    const presetDimensions: Record<string, Json> = {};
    const dimensions: Record<string, Json> = {};
    for (const path of Object.keys(from.files)) {
      if (from.files[path].dir || !path.startsWith(prefix)) continue;
      const inPack = path.slice(prefix.length);
      if (ASSET_PATTERN.test(inPack)) layer.assets.set(inPack, from.files[path]);
      const match = FILE_PATTERN.exec(inPack);
      if (!match) continue;
      const [, namespace, worldgenType, rootType, name] = match;
      const id = `${namespace}:${name}`;
      const type = worldgenType ?? rootType;
      if (type === 'world_preset' && id !== 'minecraft:normal' && !mod) continue;
      const json = await readJson(path, from);
      if (json === undefined) continue;
      for (const dimension of type === 'dimension' ? [json] : type === 'world_preset' ? Object.values(asObject(asObject(json).dimensions)) : []) {
        const generator = asObject(asObject(dimension).generator).type;
        if (typeof generator === 'string' && !withNamespace(generator).startsWith('minecraft:')) ownGenerators.add(generator);
      }
      if (type === 'world_preset' && id !== 'minecraft:normal') continue;
      layer.fileCount += 1;
      if (type === 'world_preset') {
        // Packs can also replace the default dimensions through the "normal" world preset.
        if (isObject(json) && isObject(json.dimensions)) Object.assign(presetDimensions, json.dimensions);
      } else if (type === 'dimension') {
        dimensions[id] = json;
      } else {
        layer.registries[type as Category][id] = json;
      }
    }
    Object.assign(layer.registries.dimension, presetDimensions, dimensions);
    return layer;
  };

  // Libraries a mod brings along come first, so that the mod itself can override them.
  for (const library of mod?.libraries ?? []) await addLayer(library, '');
  await addLayer(zip, root);
  for (const { directory, applies } of overlays) await addLayer(zip, root + directory, applies);
  const isTerrain = () => layers.some(({ registries: r }) =>
    [r.noise_settings, r.density_function, r.dimension, r.noise].some(entries => Object.keys(entries).length > 0));
  if (ownGenerators.size > 0) {
    codeWarnings.push(`Generates terrain with program code of its own (${[...ownGenerators].join(', ')}), which Minecraft has to run.`);
  }
  if (mod && !isTerrain()) {
    // Some mods keep their terrain in packs of their own, which they switch on themselves.
    const folders = new Set(paths.flatMap(path => /^((?:resourcepacks|datapacks|packs)\/[^/]+\/)data\/[^/]+\/(?:worldgen|dimension)\//.exec(path)?.[1] ?? []));
    for (const folder of folders) await addLayer(zip, folder);
    const biomes = layers.reduce((sum, { registries }) => sum + Object.keys(registries.biome).length, 0);
    if (isTerrain()) warnings.push(`Uses the terrain of its built-in packs: ${[...folders].map(folder => folder.split('/')[1]).join(', ')}`);
    else if (biomes > 0) {
      codeWarnings.push(`Adds ${biomes} biomes, but places them with program code, which Minecraft has to run.`);
    } else if (paths.some(path => /(chunk_?gen|world_?gen|biome_?source|level_?gen).*\.class$/i.test(path))) {
      codeWarnings.push('Seems to make terrain with program code, which Minecraft has to run.');
    } else warnings.push('This mod has no terrain files. If it makes terrain with program code, let Minecraft run it.');
  }
  const hasTerrain = layers.some(layer => layer.fileCount > 0);
  const madeFor = !hasTerrain ? null : mod?.version ?? (format !== undefined ? closestVersion(format) : null);

  return {
    id,
    madeFor,
    file,
    isMod: mod !== null,
    needsCode: codeWarnings.length > 0,
    forVersion(version) {
      const pack: Datapack = {
        id, name, madeFor, filters, loaders: mod?.loaders ?? [],
        registries: emptyRegistries(),
        assets: new Map(),
        fileCount: 0,
        warnings: [...warnings],
        codeWarnings,
      };
      for (const layer of layers) {
        if (!layer.applies(packFormatOf(version))) continue;
        for (const category of CATEGORIES) Object.assign(pack.registries[category], layer.registries[category]);
        layer.assets.forEach((asset, path) => pack.assets.set(path, asset));
        pack.fileCount += layer.fileCount;
      }
      if (!mod && pack.fileCount === 0 && pack.assets.size === 0) pack.warnings.push('No terrain files or textures found in this pack');
      return pack;
    },
  };
}

/** Applies packs on top of vanilla, first to last, like Minecraft's load order. */
export function mergeRegistries(vanilla: Registries, packs: Datapack[]): Registries {
  const merged = emptyRegistries();
  for (const category of CATEGORIES) Object.assign(merged[category], vanilla[category]);
  for (const pack of packs) {
    for (const category of CATEGORIES) {
      const folder = category.startsWith('dimension') ? category : `worldgen/${category}`;
      for (const id of Object.keys(merged[category])) {
        const [namespace, name] = id.split(':');
        const path = `${folder}/${name}.json`;
        if (pack.filters.some(f => (f.namespace?.test(namespace) ?? true) && (f.path?.test(path) ?? true))) {
          delete merged[category][id];
        }
      }
      Object.assign(merged[category], pack.registries[category]);
    }
  }
  return merged;
}
