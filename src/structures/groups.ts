import type { StructureSource } from '../worldgen/structures.ts';
import type { StructureGroup } from './types.ts';

const pathOf = (id: string) => id.slice(id.indexOf(':') + 1);
const words = (id: string) => pathOf(id).split(/[_/.-]+/).filter(Boolean);
const title = (parts: string[]) => parts.map(part => part[0].toUpperCase() + part.slice(1)).join(' ');

export const structureName = (id: string) => title(words(id));

/** What the variants of a structure have in common: "village_plains" and "village_taiga" are both a "village". */
export const groupKey = (set: string, id: string) => `${set}|${words(id)[0] ?? id}`;

/** Puts variants together. Only within a set, since other structures may merely start with the same word. */
export function groupStructures(sources: StructureSource[]): StructureGroup[] {
  const groups = new Map<string, string[]>();
  for (const { id, kinds } of sources) {
    for (const kind of kinds) {
      const key = groupKey(id, kind);
      groups.set(key, [...(groups.get(key) ?? []), kind]);
    }
  }
  const named = [...groups].map(([key, kinds]) => {
    const [first, ...rest] = kinds.map(words);
    let shared = first.length;
    for (const other of rest) while (first.slice(0, shared).join() !== other.slice(0, shared).join()) shared -= 1;
    return { key, name: title(first.slice(0, Math.max(1, shared))), kinds };
  });
  // Packs may use names that exist already, so say where those are from.
  const isTwice = (name: string) => named.filter(group => group.name === name).length > 1;
  const twice = new Set(named.map(({ name }) => name).filter(isTwice));
  const from = (id: string) => id.slice(0, id.indexOf(':'));
  return named.map(group => {
    if (!twice.has(group.name)) return group;
    const isAlone = named.every(other => other === group || other.name !== group.name || from(other.kinds[0]) !== from(group.kinds[0]));
    return { ...group, name: `${group.name} (${isAlone ? from(group.kinds[0]) : group.key.split('|')[0]})` };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
