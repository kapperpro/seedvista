/** Puts the blocks of templates where they belong. */
import { JavaRandom } from '../worldgen/javaRandom.ts';
import type { Position } from '../worldgen/structureData.ts';
import { asObject, withNamespace, withoutNamespace, type JsonObject } from '../worldgen/types.ts';
import { placeIn, type Ground, type Piece } from './assemble.ts';
import { parseState, turnState } from './blockState.ts';
import type { Grid } from './Grid.ts';
import type { Library } from './Library.ts';

const NOTHING = /^minecraft:(structure_block|structure_void|jigsaw|barrier|light)$/;
const AIR = /^minecraft:(cave_|void_)?air$/;
/** How far the ground is raised below pieces that would hang in the air. */
const MAX_FOUNDATION = 12;

/** The numbers Minecraft draws for a position. */
function randomAt([x, y, z]: Position): JavaRandom {
  const mixed = BigInt.asIntN(64, BigInt(Math.imul(x, 3129871)) ^ (BigInt(z) * 116129781n) ^ BigInt(y));
  return new JavaRandom().seedWith(BigInt.asIntN(64, mixed * mixed * 42317861n + mixed * 11n) >> 16n);
}

type Change = (at: Position, state: number) => number;

/** Processors replace blocks by rules, or leave some out. Those that are not known do nothing. */
function changesOf(processors: JsonObject[], grid: Grid, isWater: (at: Position) => boolean): Change[] {
  return processors.flatMap((processor): Change[] => {
    const type = withoutNamespace(processor.processor_type);
    if (type === 'block_rot') {
      const integrity = typeof processor.integrity === 'number' ? processor.integrity : 1;
      return processor.rottable_blocks === undefined ? [(at, state) => (randomAt(at).nextFloat() <= integrity ? state : 0)] : [];
    }
    if (type !== 'rule' || !Array.isArray(processor.rules)) return [];
    const rules = processor.rules.map(asObject).map(({ input_predicate: input, location_predicate: location, position_predicate: position, output_state: output }) => {
      const test = asObject(input);
      const there = asObject(location);
      return {
        kind: withoutNamespace(test.predicate_type),
        name: withNamespace(String(test.block ?? parseState(test.block_state ?? 'air').name)),
        chance: typeof test.probability === 'number' ? test.probability : 1,
        inWater: withoutNamespace(there.predicate_type) === 'block_match' && withoutNamespace(there.block) === 'water',
        // Other tests of what is there, or of where it is, never fit.
        isOff: !['', 'always_true', 'block_match'].includes(withoutNamespace(there.predicate_type)) || !['', 'always_true'].includes(withoutNamespace(asObject(position).predicate_type))
          || (withoutNamespace(there.predicate_type) === 'block_match' && withoutNamespace(there.block) !== 'water'),
        output: parseState(output),
      };
    }).filter(({ isOff }) => !isOff);
    return [(at, state) => {
      const { name } = grid.states[state];
      let random: JavaRandom | undefined;
      for (const rule of rules) {
        if (rule.kind !== 'always_true' && rule.name !== name) continue;
        if (rule.kind.startsWith('random_') && (random ??= randomAt(at)).nextFloat() >= rule.chance) continue;
        if (rule.inWater && !isWater(at)) continue;
        return AIR.test(rule.output.name) ? 0 : grid.numberOf(rule.output);
      }
      return state;
    }];
  });
}

export function placePiece(piece: Piece, library: Library, grid: Grid, ground: Ground) {
  const template = library.templates.get(piece.template);
  if (!template) return;
  const { rotation, isMirrored = false, followsGround, clears, processors = [], integrity = 1 } = piece;
  const { seaLevel, fluid } = ground.config;
  const isWater = ([x, y, z]: Position) => fluid === 'water' && y < seaLevel && y >= ground.roughHeightAt(x, z, false);
  const numbers = template.states.map(state => {
    if (NOTHING.test(state.name)) return -1;
    if (AIR.test(state.name)) return clears ? 0 : -1;
    return grid.numberOf(turnState(state, rotation, isMirrored));
  });
  const changes = changesOf(processors, grid, isWater);
  const { blocks } = template;
  for (let i = 0; i < blocks.length; i += 4) {
    let number = numbers[blocks[i + 3]];
    if (number < 0) continue;
    const at = placeIn(piece, [blocks[i], blocks[i + 1], blocks[i + 2]]);
    if (followsGround) at[1] = ground.heightAt(at[0], at[2], true) - 1 + blocks[i + 1];
    if (integrity < 1 && randomAt(at).nextFloat() > integrity) continue;
    if (number > 0) {
      const before = number;
      for (const change of changes) if (number > 0) number = change(at, number);
      if (number === 0 && before > 0 && !clears) continue;
    }
    grid.set(at[0], at[1], at[2], number);
  }
}

/** Minecraft raises the ground below villages. This fills the gap below a piece instead. */
export function supportPiece(piece: Piece, library: Library, grid: Grid, ground: Ground, material: string) {
  const template = library.templates.get(piece.template);
  if (!template || piece.followsGround) return;
  const soil = grid.numberOf(parseState(material));
  const { size: [width, , depth] } = template;
  for (let dz = 0; dz < depth; dz += 1) {
    for (let dx = 0; dx < width; dx += 1) {
      const [x, y, z] = placeIn(piece, [dx, 0, dz]);
      if (grid.get(x, y, z) === 0) continue;
      // What is too much of it is in the ground.
      const bottom = Math.max(ground.roughHeightAt(x, z, false) - 2, y - MAX_FOUNDATION);
      for (let below = y - 1; below >= bottom && grid.get(x, below, z) === 0; below -= 1) grid.set(x, below, z, soil);
    }
  }
}
