import JSZip from 'jszip';
import { IS_WEBSITE } from '../target.ts';
import { asObject, CATEGORIES, emptyRegistries, withNamespace, type Json, type JsonObject, type Registries } from './types.ts';
import { list } from './checks.ts';
import { categoryOf, foldersOf, fromModern } from './modernFormat.ts';
import { readModInfo, type ModInfo } from './mods.ts';
import { accepts, closestVersion, packFormatOf, type VersionId } from './versions.ts';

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
  /** Files about structures, by path: one collection for the pack itself, and one for each pack or library inside. */
  structures: Map<string, JSZip.JSZipObject>[];
  /** Terrain files. */
  fileCount: number;
  warnings: string[];
  /** Problems that go away when Minecraft runs the mods. */
  codeWarnings: string[];
  /** Whether part of the terrain is made by program code. */
  needsCode: boolean;
}

/** The pack itself or one of its overlays. */
interface Layer {
  applies: (packFormat: number) => boolean;
  registries: Registries;
  assets: Map<string, JSZip.JSZipObject>;
  structures: Map<string, JSZip.JSZipObject>;
  /** Whether it belongs to the layer before it. */
  isOverlay: boolean;
  fileCount: number;
}

const ASSET_PATTERN = /^assets\/[^/]+\/(textures\/.+\.png|(blockstates|models)\/.+\.json|lang\/en_us\.json)$/;

const FILE_PATTERN =
  /^data\/([^/]+)\/(?:worldgen\/(noise|noise_settings|density_function|biome|placed_feature|configured_feature|configured_carver|feature|carver|material_rule|material_condition|multi_noise_biome_source_parameter_list|world_preset)|(dimension|dimension_type))\/(.+)\.json$/;

export const STRUCTURE_PATTERN =
  /^data\/[^/]+\/(?:worldgen\/(?:structure|structure_set|template_pool|processor_list)\/.+\.json|tags\/worldgen\/biome\/.+\.json|structure\/.+\.nbt)$/;

/** Files for libraries that change the world while the game starts. */
const MODIFIER_PATTERN = /^data\/[^/]+\/(lithostitched\/worldgen_modifier|(?:neo)?forge\/biome_modifier)\/.+\.json$/;
/** What such files change that is not shown anyway. */
const HARMLESS_CHANGE = /feature|structure|pool|spawn|processor/;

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
function rangeOf(entry: JsonObject, formats: Json): [min: number | undefined, max: number | undefined] {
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
  return [min, max];
}

function overlayApplies(entry: JsonObject, packFormat: number): boolean {
  const [min, max] = rangeOf(entry, entry.formats);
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
  /** Formats the pack says it works with. */
  let formats: [min: number, max: number] | null = null;
  let needsCode = false;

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
      if (isObject(meta.pack)) {
        format = formatOf(meta.pack);
        const [min, max] = rangeOf(meta.pack, meta.pack.supported_formats);
        if (format !== undefined) formats = [Math.min(format, min ?? format), Math.max(format, max ?? format)];
      }
      const optional = ['fabric:overlays', 'neoforge:overlays', 'forge:overlays'].flatMap(key => {
        const { entries } = asObject(meta[key]);
        return Array.isArray(entries) ? entries.map(entry => String(asObject(entry).directory)) : [];
      });
      if (optional.length > 0) codeWarnings.push(`Left out parts that depend on other mods or on settings: ${list(optional)}`);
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
  const worldTypes = new Set<string>();
  const changes = new Set<string>();
  let conditional = 0;
  const addLayer = async (from: JSZip, prefix: string, applies?: Layer['applies']) => {
    const layer: Layer = {
      applies: applies ?? (() => true), isOverlay: applies !== undefined, registries: emptyRegistries(), assets: new Map(), structures: new Map(), fileCount: 0,
    };
    layers.push(layer);
    const presetDimensions: Record<string, Json> = {};
    const dimensions: Record<string, Json> = {};
    for (const path of Object.keys(from.files)) {
      if (from.files[path].dir || !path.startsWith(prefix)) continue;
      const inPack = path.slice(prefix.length);
      if (ASSET_PATTERN.test(inPack)) layer.assets.set(inPack, from.files[path]);
      if (STRUCTURE_PATTERN.test(inPack)) layer.structures.set(inPack, from.files[path]);
      if (MODIFIER_PATTERN.test(inPack)) {
        const { type: change } = asObject(await readJson(path, from));
        if (typeof change === 'string' && !HARMLESS_CHANGE.test(change)) changes.add(change);
      }
      const match = FILE_PATTERN.exec(inPack);
      if (!match) continue;
      const [, namespace, worldgenType, rootType, name] = match;
      const id = `${namespace}:${name}`;
      const type = rootType ?? worldgenType;
      const json = await readJson(path, from);
      if (json === undefined) continue;
      for (const dimension of type === 'dimension' ? [json] : type === 'world_preset' ? Object.values(asObject(asObject(json).dimensions)) : []) {
        const generator = asObject(asObject(dimension).generator).type;
        if (typeof generator === 'string' && !withNamespace(generator).startsWith('minecraft:')) ownGenerators.add(generator);
      }
      if (type === 'world_preset' && id !== 'minecraft:normal') {
        const hasTerrain = Object.values(asObject(asObject(json).dimensions)).some(dimension => withNamespace(String(asObject(asObject(dimension).generator).type)) === 'minecraft:noise');
        if (hasTerrain) worldTypes.add(id);
        continue;
      }
      if (['fabric:load_conditions', 'neoforge:conditions', 'forge:conditions'].some(key => key in asObject(json))) conditional += 1;
      layer.fileCount += 1;
      if (type === 'world_preset') {
        // Packs can also replace the default dimensions through the "normal" world preset.
        if (isObject(json) && isObject(json.dimensions)) {
          for (const [key, dimension] of Object.entries(json.dimensions)) presetDimensions[key] = fromModern('dimension', dimension);
        }
      } else if (type === 'dimension') {
        dimensions[id] = fromModern('dimension', json);
      } else {
        const category = categoryOf(type);
        layer.registries[category][id] = fromModern(category, json);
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
    needsCode = true;
    codeWarnings.push(`Generates terrain with program code of its own (${[...ownGenerators].join(', ')}), which Minecraft has to run.`);
  }
  if (mod && !isTerrain()) {
    // Some mods keep their terrain in packs of their own, which they switch on themselves.
    const folders = new Set(paths.flatMap(path => /^((?:resourcepacks|datapacks|packs)\/[^/]+\/)data\/[^/]+\/(?:worldgen|dimension)\//.exec(path)?.[1] ?? []));
    for (const folder of folders) await addLayer(zip, folder);
    const biomes = layers.reduce((sum, { registries }) => sum + Object.keys(registries.biome).length, 0);
    if (isTerrain()) warnings.push(`Uses the terrain of its built-in packs: ${[...folders].map(folder => folder.split('/')[1]).join(', ')}`);
    else if (biomes > 0) {
      needsCode = true;
      codeWarnings.push(`Adds ${biomes} biomes, but places them with program code, which Minecraft has to run.`);
    } else if (paths.some(path => /(chunk_?gen|world_?gen|biome_?source|level_?gen).*\.class$/i.test(path))) {
      needsCode = true;
      codeWarnings.push('Seems to make terrain with program code, which Minecraft has to run.');
    } else warnings.push(`This mod has no terrain files. If it makes terrain with program code, ${IS_WEBSITE ? 'that is missing here' : 'let Minecraft run it'}.`);
  }
  if (mod?.biomeLibrary && !needsCode && layers.some(({ registries }) => Object.keys(registries.biome).length > 0)) {
    needsCode = true;
    codeWarnings.push(`Places biomes with program code, through ${mod.biomeLibrary}, which Minecraft has to run.`);
  }
  if (changes.size > 0) {
    needsCode = true;
    codeWarnings.push(`Changes terrain through a library that Minecraft has to run (${list(changes)}).`);
  }
  if (worldTypes.size > 0) codeWarnings.push(`Its world types are not shown, only the default one: ${list(worldTypes)}`);
  if (conditional > 0) codeWarnings.push(`${conditional} terrain ${conditional === 1 ? 'file only counts' : 'files only count'} under conditions, such as certain mods being there, but ${conditional === 1 ? 'is' : 'are'} always used here.`);
  if (!mod) {
    const inOverlay = (path: string) => overlays.some(({ directory }) => path.startsWith(root + directory));
    const others = paths.filter(path => path.endsWith('/pack.mcmeta') && path !== `${root}pack.mcmeta` && !inOverlay(path)).map(path => path.slice(0, -'/pack.mcmeta'.length));
    if (others.length > 0) warnings.push(`Holds several packs, of which only one is used. Add these on their own: ${list(others)}`);
  }
  const hasTerrain = layers.some(layer => layer.fileCount > 0);
  const madeFor = !hasTerrain ? null : mod?.version ?? (format !== undefined ? closestVersion(format) : null);

  return {
    id,
    madeFor,
    file,
    isMod: mod !== null,
    needsCode,
    forVersion(version) {
      const pack: Datapack = {
        id, name, madeFor, filters, loaders: mod?.loaders ?? [],
        registries: emptyRegistries(),
        assets: new Map(),
        structures: [],
        fileCount: 0,
        warnings: [...warnings],
        codeWarnings: [...codeWarnings],
        needsCode,
      };
      const packFormat = packFormatOf(version);
      if (mod && hasTerrain) {
        const answers = mod.requirements.map(requirement => accepts(requirement, version));
        if (answers.length > 0 && answers.every(answer => answer === false)) {
          pack.codeWarnings.push(`Made for another Minecraft version (${list(mod.requirements)}), but shown with ${version}, so terrain can differ.`);
        }
      } else if (hasTerrain && formats && (packFormat < formats[0] || packFormat > formats[1])) {
        const made = formats[0] === formats[1] ? `format ${formats[0]}` : `formats ${formats[0]} to ${formats[1]}`;
        pack.codeWarnings.push(`Made for another Minecraft version (data pack ${made}), but shown with ${version} (${packFormat}), so terrain can differ.`);
      }
      for (const layer of layers) {
        if (!layer.applies(packFormat)) continue;
        for (const category of CATEGORIES) Object.assign(pack.registries[category], layer.registries[category]);
        layer.assets.forEach((asset, path) => pack.assets.set(path, asset));
        if (layer.isOverlay) layer.structures.forEach((file, path) => pack.structures.at(-1)?.set(path, file));
        else pack.structures.push(new Map(layer.structures));
        pack.fileCount += layer.fileCount;
      }
      if (!mod && pack.fileCount === 0 && pack.assets.size === 0) pack.warnings.push('No terrain files or textures found in this pack');
      return pack;
    },
  };
}

/** Whether a pack hides a file of the packs before it. */
export function hides(pack: Datapack, namespace: string, path: string): boolean {
  return pack.filters.some(filter => (filter.namespace?.test(namespace) ?? true) && (filter.path?.test(path) ?? true));
}

/** Applies packs on top of vanilla, first to last, like Minecraft's load order. */
export function mergeRegistries(vanilla: Registries, packs: Datapack[]): Registries {
  const merged = emptyRegistries();
  for (const category of CATEGORIES) Object.assign(merged[category], vanilla[category]);
  for (const pack of packs) {
    for (const category of CATEGORIES) {
      const folders = foldersOf(category);
      for (const id of Object.keys(merged[category])) {
        const [namespace, name] = id.split(':');
        if (folders.some(folder => hides(pack, namespace, `${folder}/${name}.json`))) delete merged[category][id];
      }
      Object.assign(merged[category], pack.registries[category]);
    }
  }
  return merged;
}
