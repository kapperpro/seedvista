import { NbtFile, NbtType, type NbtCompound } from 'deepslate/nbt';
import type { Position } from '../worldgen/structureData.ts';
import { asObject, withNamespace, withoutNamespace, type Json, type JsonObject } from '../worldgen/types.ts';
import { parseState, type BlockState } from './blockState.ts';

/** A place where two pieces of a building can meet. */
export interface Jigsaw {
  at: Position;
  /** Which way it faces, and which way its upper side does. */
  front: string;
  top: string;
  name: string;
  target: string;
  pool: string;
  isRollable: boolean;
  selectionPriority: number;
  placementPriority: number;
}

/** A building block of structures, as Minecraft stores it. */
export interface FullTemplate {
  size: Position;
  states: BlockState[];
  /** Per block: X, Y, Z, and index of its state. */
  blocks: Int16Array;
  jigsaws: Jigsaw[];
}

export interface Pool {
  elements: { element: JsonObject; weight: number }[];
  fallback: string;
}

export const EMPTY_POOL = 'minecraft:empty';

function readTemplate(bytes: Uint8Array): FullTemplate {
  const { root } = NbtFile.read(bytes);
  const triple = (list: { get(index: number): { getAsNumber(): number } | undefined }) =>
    [0, 1, 2].map(i => list.get(i)?.getAsNumber() ?? 0) as Position;
  const palette = root.has('palettes') ? root.getList('palettes', NbtType.List).get(0) : root.getList('palette', NbtType.Compound);
  const states: BlockState[] = [];
  palette?.forEach(entry => {
    const state = entry as NbtCompound;
    const properties: Record<string, string> = {};
    const given = state.getCompound(state.has('Properties') ? 'Properties' : 'properties');
    for (const key of given.keys()) properties[key] = given.getString(key);
    states.push({ name: withNamespace(state.getString('Name') || state.getString('id') || 'air'), properties });
  });
  const jigsaws: Jigsaw[] = [];
  const list: number[] = [];
  root.getList('blocks', NbtType.Compound).forEach(block => {
    const at = triple(block.getList('pos', NbtType.Int));
    let index = block.getNumber('state');
    const state = states[index];
    if (!state) return;
    if (state.name === 'minecraft:jigsaw') {
      const nbt = block.getCompound('nbt');
      const [front, top] = (state.properties.orientation ?? 'north_up').split('_');
      const id = (key: string) => withNamespace(nbt.getString(key) || 'empty');
      const joint = nbt.getString('joint');
      jigsaws.push({
        at, front, top, name: id('name'), target: id('target'), pool: id('pool'),
        isRollable: joint ? joint === 'rollable' : front === 'up' || front === 'down',
        selectionPriority: nbt.getNumber('selection_priority'), placementPriority: nbt.getNumber('placement_priority'),
      });
      index = states.push(parseState(nbt.getString('final_state') || 'air')) - 1;
    }
    list.push(...at, index);
  });
  // Minecraft sorts the blocks of a template.
  jigsaws.sort(({ at: a }, { at: b }) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2]);
  return { size: triple(root.getList('size', NbtType.Int)), states, blocks: Int16Array.from(list), jigsaws };
}

/** What buildings are made of. Files are read ahead, so that they are there when needed. */
export class Library {
  readonly pools = new Map<string, Pool | null>();
  readonly templates = new Map<string, FullTemplate | null>();
  readonly processors = new Map<string, JsonObject[]>();
  private readonly read: (path: string) => Promise<Uint8Array | null>;
  private readonly pending = new Map<string, Promise<void>>();

  constructor(read: (path: string) => Promise<Uint8Array | null>) {
    this.read = read;
  }

  private once(key: string, load: () => Promise<void>): Promise<void> {
    let pending = this.pending.get(key);
    if (!pending) {
      this.pending.set(key, (pending = load()));
      // Offline: try again next time.
      pending.catch(() => this.pending.delete(key));
    }
    return pending;
  }

  private async readJson(folder: string, id: string): Promise<Json> {
    const bytes = await this.read(`data/${withNamespace(id).replace(':', `/${folder}/`)}.json`);
    if (!bytes) return undefined;
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return undefined;
    }
  }

  template(id: string): Promise<void> {
    return this.once(`template ${id}`, async () => {
      const bytes = await this.read(`data/${id.replace(':', '/structure/')}.nbt`);
      try {
        this.templates.set(id, bytes && readTemplate(bytes));
      } catch {
        this.templates.set(id, null);
      }
    });
  }

  /** Reads everything that a structure of pools may be made of. */
  async everythingFor({ start_pool: start, pool_aliases: aliases }: JsonObject): Promise<void> {
    const seen = new Set<string>();
    const visit = async (id: string): Promise<void> => {
      if (seen.has(id) || id === EMPTY_POOL) return;
      seen.add(id);
      await this.once(`pool ${id}`, async () => {
        const json = await this.readJson('worldgen/template_pool', id);
        this.pools.set(id, json === undefined ? null : readPool(json));
      });
      await visitPool(this.pools.get(id));
    };
    const visitPool = async (pool: Pool | null | undefined): Promise<void> => {
      if (!pool) return;
      await Promise.all([visit(pool.fallback), ...pool.elements.map(({ element }) => visitElement(element))]);
    };
    const visitElement = async (element: JsonObject): Promise<void> => {
      if (Array.isArray(element.elements)) await Promise.all(element.elements.map(child => visitElement(asObject(child))));
      const { processors, location } = element;
      if (typeof processors === 'string') await this.processorsOf(withNamespace(processors));
      if (typeof location !== 'string') return;
      const id = withNamespace(location);
      await this.template(id);
      await Promise.all((this.templates.get(id)?.jigsaws ?? []).map(({ pool }) => visit(pool)));
    };
    const targets = [...JSON.stringify(aliases ?? '').matchAll(/"(?:target|data)":"([^"]+)"/g)].map(match => withNamespace(match[1]));
    await Promise.all([typeof start === 'string' ? visit(withNamespace(start)) : visitPool(readPool(start)), ...targets.map(visit)]);
  }

  private processorsOf(id: string): Promise<void> {
    return this.once(`processors ${id}`, async () => {
      this.processors.set(id, listProcessors(await this.readJson('worldgen/processor_list', id)));
    });
  }
}

export function listProcessors(json: Json): JsonObject[] {
  const list = Array.isArray(json) ? json : asObject(json).processors;
  return Array.isArray(list) ? list.map(asObject) : [];
}

function readPool(json: Json): Pool {
  const { elements, fallback } = asObject(json);
  return {
    elements: Array.isArray(elements)
      ? elements.map(asObject).map(({ element, weight }) => ({ element: asObject(element), weight: typeof weight === 'number' ? weight : 1 }))
      : [],
    fallback: withNamespace(typeof fallback === 'string' ? fallback : 'empty'),
  };
}

export const isEmptyElement = (element: JsonObject) => withoutNamespace(element.element_type) === 'empty_pool_element';
