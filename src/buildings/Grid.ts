import { stateKey, type BlockState } from './blockState.ts';

/** Bits of a position inside of a section. */
const BITS = 4;
const SIZE = 1 << BITS;
const MASK = SIZE - 1;
/** One number for the position of a section, wherever in the world. */
const sectionKey = (x: number, y: number, z: number) => ((x + 2 ** 21) * 2 ** 22 + z + 2 ** 21) * 2 ** 8 + y + 2 ** 7;

export interface Section {
  x: number;
  y: number;
  z: number;
  /** Per block (y, z, x) the number of its state, or 0 for nothing. */
  blocks: Uint16Array;
}

/** The blocks of a building, wherever it is. */
export class Grid {
  /** The states used, by their numbers. The first stands for nothing. */
  readonly states: BlockState[] = [{ name: 'minecraft:air', properties: {} }];
  readonly sections = new Map<number, Section>();
  private readonly numbers = new Map<string, number>();
  private last: Section | null = null;

  numberOf(state: BlockState): number {
    const key = stateKey(state);
    let number = this.numbers.get(key);
    if (number === undefined) this.numbers.set(key, (number = this.states.push(state) - 1));
    return number;
  }

  private section(x: number, y: number, z: number): Section | null {
    const [sx, sy, sz] = [x >> BITS, y >> BITS, z >> BITS];
    const { last } = this;
    if (last && last.x === sx && last.y === sy && last.z === sz) return last;
    const found = this.sections.get(sectionKey(sx, sy, sz)) ?? null;
    if (found) this.last = found;
    return found;
  }

  get(x: number, y: number, z: number): number {
    return this.section(x, y, z)?.blocks[((y & MASK) << (2 * BITS)) | ((z & MASK) << BITS) | (x & MASK)] ?? 0;
  }

  set(x: number, y: number, z: number, number: number) {
    let section = this.section(x, y, z);
    if (!section) {
      if (number === 0) return;
      section = { x: x >> BITS, y: y >> BITS, z: z >> BITS, blocks: new Uint16Array(SIZE ** 3) };
      this.sections.set(sectionKey(section.x, section.y, section.z), section);
      this.last = section;
    }
    section.blocks[((y & MASK) << (2 * BITS)) | ((z & MASK) << BITS) | (x & MASK)] = number;
  }

  /** Calls `use` for every block there is. */
  forEach(use: (x: number, y: number, z: number, number: number) => void) {
    for (const { x, y, z, blocks } of this.sections.values()) {
      for (let i = 0; i < blocks.length; i += 1) {
        if (blocks[i] !== 0) use(x * SIZE + (i & MASK), y * SIZE + (i >> (2 * BITS)), z * SIZE + ((i >> BITS) & MASK), blocks[i]);
      }
    }
  }
}
