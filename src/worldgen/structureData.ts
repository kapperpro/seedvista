import { NbtFile, NbtType } from 'deepslate/nbt';
import { minecraftJar } from '../mojang/minecraft.ts';
import { hides, STRUCTURE_PATTERN, type Datapack } from './datapack.ts';
import { asObject, withNamespace, type Json, type JsonObject } from './types.ts';
import type { VersionId } from './versions.ts';

export type Position = [x: number, y: number, z: number];

/** What matters of a building block of structures: its size, and the names of its connections. */
export interface Template {
  size: Position;
  jigsaws: { name: string; at: Position }[];
}

/** What Minecraft and packs say about where structures are. */
export interface StructureData {
  version: VersionId;
  sets: Record<string, JsonObject>;
  structures: Record<string, JsonObject>;
  /** Pools that structures start with. */
  pools: Record<string, JsonObject>;
  /** Ids of the biomes in each tag that is needed. */
  biomeTags: Record<string, string[]>;
  templates: Record<string, Template>;
  /** Files that could not be read. */
  broken: string[];
}

const PORTALS = Array.from({ length: 10 }, (_, i) => `minecraft:ruined_portal/portal_${i + 1}`);
const GIANT_PORTALS = Array.from({ length: 3 }, (_, i) => `minecraft:ruined_portal/giant_portal_${i + 1}`);
export const portalNames = { usual: PORTALS, giant: GIANT_PORTALS };
export const MONUMENT_TAG = 'minecraft:required_ocean_monument_surrounding';

export type Reader = () => Promise<Uint8Array | null>;

function readTemplate(bytes: Uint8Array): Template {
  const { root } = NbtFile.read(bytes);
  const triple = (list: { get(index: number): { getAsNumber(): number } | undefined }) =>
    [0, 1, 2].map(i => list.get(i)?.getAsNumber() ?? 0) as Position;
  const palette = root.has('palettes') ? root.getList('palettes', NbtType.List).get(0) : root.getList('palette', NbtType.Compound);
  const isJigsaw: boolean[] = [];
  // The name of a block is its "id" since 26.3.
  palette?.forEach(state => isJigsaw.push(['Name', 'id'].some(key => (state as { getString?(key: string): string }).getString?.(key) === 'minecraft:jigsaw')));
  const jigsaws: Template['jigsaws'] = [];
  root.getList('blocks', NbtType.Compound).forEach(block => {
    if (isJigsaw[block.getNumber('state')]) {
      jigsaws.push({ name: withNamespace(block.getCompound('nbt').getString('name') || 'minecraft:empty'), at: triple(block.getList('pos', NbtType.Int)) });
    }
  });
  // Minecraft sorts the blocks of a template.
  jigsaws.sort(({ at: a }, { at: b }) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2]);
  return { size: triple(root.getList('size', NbtType.Int)), jigsaws };
}

/** Elements of a pool, including those inside of lists. */
export function elementsOf(pool: Json): JsonObject[] {
  const { elements } = asObject(pool);
  const visit = (element: JsonObject): JsonObject[] => [element, ...(Array.isArray(element.elements) ? element.elements.flatMap(child => visit(asObject(child))) : [])];
  return Array.isArray(elements) ? elements.flatMap(entry => visit(asObject(asObject(entry).element))) : [];
}

/** The files about structures from Minecraft and from packs, first to last: per path, the file of each that has it. */
export async function structureFiles(version: VersionId, packs: Datapack[]): Promise<Map<string, Reader[]>> {
  const jar = minecraftJar(version);
  const files = new Map<string, Reader[]>();
  for (const path of await jar.list()) if (STRUCTURE_PATTERN.test(path)) files.set(path, [() => jar.read(path)]);
  for (const pack of packs) {
    if (pack.filters.length > 0) {
      for (const path of files.keys()) {
        const [, namespace, name] = /^data\/([^/]+)\/(.+)$/.exec(path)!;
        if (hides(pack, namespace, name)) files.delete(path);
      }
    }
    for (const part of pack.structures) {
      part.forEach((file, path) => files.set(path, [...(files.get(path) ?? []), () => file.async('uint8array')]));
    }
  }
  return files;
}

/** Reads what Minecraft's own files and packs, first to last, say about structures. */
export async function loadStructures(version: VersionId, packs: Datapack[], given?: Map<string, Reader[]>): Promise<StructureData> {
  const files = given ?? await structureFiles(version, packs);
  const data: StructureData = { version, sets: {}, structures: {}, pools: {}, biomeTags: {}, templates: {}, broken: [] };
  const pathOf = (folder: string, id: string, ending = 'json') => `data/${withNamespace(id).replace(':', `/${folder}/`)}.${ending}`;
  const readJson = async (path: string, read: Reader): Promise<Json> => {
    try {
      return JSON.parse(new TextDecoder().decode((await read())!));
    } catch (error) {
      // Parts of Minecraft that did not arrive are no fault of a file.
      if (!(error instanceof SyntaxError)) throw error;
      data.broken.push(path);
      return undefined;
    }
  };
  const readTop = async (path: string): Promise<Json> => {
    const read = files.get(path)?.at(-1);
    return read && readJson(path, read);
  };
  const readAll = async (folder: string, into: Record<string, JsonObject>) => {
    const pattern = new RegExp(`^data/([^/]+)/${folder}/(.+)\\.json$`);
    const found = [...files.keys()].flatMap(path => { const match = pattern.exec(path); return match ? [{ path, id: `${match[1]}:${match[2]}` }] : []; });
    const contents = await Promise.all(found.map(({ path }) => readTop(path)));
    found.forEach(({ id }, i) => { if (contents[i] !== undefined) into[id] = asObject(contents[i]); });
  };

  const readTag = async (id: string): Promise<void> => {
    if (id in data.biomeTags) return;
    const path = pathOf('tags/worldgen/biome', id);
    const layers = files.get(path);
    if (!layers) return;
    data.biomeTags[id] = [];
    let entries: string[] = [];
    for (const json of await Promise.all(layers.map(read => readJson(path, read)))) {
      const { replace, values } = asObject(json);
      if (replace === true) entries = [];
      if (!Array.isArray(values)) continue;
      for (const value of values) {
        const entry = typeof value === 'string' ? value : asObject(value).id;
        if (typeof entry === 'string') entries.push(entry.startsWith('#') ? `#${withNamespace(entry.slice(1))}` : withNamespace(entry));
      }
    }
    data.biomeTags[id] = entries;
    await Promise.all(entries.filter(entry => entry.startsWith('#')).map(entry => readTag(entry.slice(1))));
  };

  await Promise.all([readAll('worldgen/structure_set', data.sets), readAll('worldgen/structure', data.structures)]);
  const structures = Object.values(data.structures);
  const tags = [
    MONUMENT_TAG,
    ...[...structures.map(({ biomes }) => biomes), ...Object.values(data.sets).map(({ placement }) => asObject(placement).preferred_biomes)]
      .flat().filter((entry): entry is string => typeof entry === 'string' && entry.startsWith('#')).map(entry => withNamespace(entry.slice(1))),
  ];
  const starts = new Set(structures.flatMap(({ start_pool: pool }) => (typeof pool === 'string' ? [withNamespace(pool)] : [])));
  await Promise.all([
    ...new Set(tags)].map(readTag));
  await Promise.all([...starts].map(async id => {
    const pool = await readTop(pathOf('worldgen/template_pool', id));
    if (pool !== undefined) data.pools[id] = asObject(pool);
  }));

  const templates = new Set([...PORTALS, ...GIANT_PORTALS]);
  for (const pool of [...Object.values(data.pools), ...structures.map(({ start_pool: pool }) => pool)]) {
    for (const { location } of elementsOf(pool)) if (typeof location === 'string') templates.add(withNamespace(location));
  }
  await Promise.all([...templates].map(async id => {
    const path = pathOf('structure', id, 'nbt');
    const bytes = await files.get(path)?.at(-1)?.();
    if (!bytes) return;
    try {
      data.templates[id] = readTemplate(bytes);
    } catch {
      data.broken.push(path);
    }
  }));
  return data;
}
