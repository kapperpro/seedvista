/** Blocks with their properties, and how those change when a building is turned. */
import { asObject, withNamespace, type Json } from '../worldgen/types.ts';
import type { Rotation } from '../worldgen/structures.ts';

export interface BlockState {
  name: string;
  properties: Record<string, string>;
}

export const AIR: BlockState = { name: 'minecraft:air', properties: {} };

const SIDES = ['north', 'east', 'south', 'west'];

/** Reads "oak_stairs[facing=north]", or the forms used in files. */
export function parseState(json: Json): BlockState {
  if (typeof json === 'string') {
    const [, name, list = ''] = /^([^[]+)(?:\[(.*)\])?$/.exec(json.trim()) ?? [, 'air'];
    return { name: withNamespace(name!), properties: Object.fromEntries(list.split(',').filter(Boolean).map(pair => pair.split('=').map(part => part.trim()))) };
  }
  // The name of a block is its "id" since 26.3.
  const { Name, id, Properties, properties } = asObject(json);
  const given = asObject(Properties ?? properties);
  return { name: withNamespace(String(Name ?? id ?? 'air')), properties: Object.fromEntries(Object.entries(given).map(([key, value]) => [key, String(value)])) };
}

export const stateKey = ({ name, properties }: BlockState) =>
  `${name}[${Object.keys(properties).sort().map(key => `${key}=${properties[key]}`).join()}]`;

export function turnSide(side: string, rotation: Rotation): string {
  const at = SIDES.indexOf(side);
  return at < 0 ? side : SIDES[(at + rotation) % 4];
}

/** A block of a building that is mirrored from west to east first, and then turned. */
export function turnState({ name, properties }: BlockState, rotation: Rotation, isMirrored: boolean): BlockState {
  if (rotation === 0 && !isMirrored) return { name, properties };
  const flip = (side: string) => (isMirrored ? ({ east: 'west', west: 'east' }[side] ?? side) : side);
  const turn = (side: string) => turnSide(flip(side), rotation);
  const turned: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (SIDES.includes(key)) turned[turn(key)] = value;
    else if (key === 'axis') turned[key] = rotation % 2 === 0 ? value : ({ x: 'z', z: 'x' }[value] ?? value);
    else if (key === 'rotation') turned[key] = String((((isMirrored ? 16 - Number(value) : Number(value)) + rotation * 4) % 16));
    else if (key === 'hinge' && isMirrored) turned[key] = value === 'left' ? 'right' : 'left';
    else if (key === 'shape' && isMirrored && /_(left|right)$/.test(value)) turned[key] = value.replace(/left|right/, side => (side === 'left' ? 'right' : 'left'));
    else if (key === 'shape' && /north|east|south|west/.test(value)) {
      const sides = value.split('_').map(turn);
      // Rails are named from north to south and from west to east.
      const order = value.startsWith('ascending') ? sides : sides.sort((a, b) => 'nswe'.indexOf(a[0]) - 'nswe'.indexOf(b[0]));
      turned[key] = order.join('_');
    } else if (key === 'facing' || key === 'orientation') turned[key] = value.split('_').map(turn).join('_');
    else turned[key] = value;
  }
  return { name, properties: turned };
}
