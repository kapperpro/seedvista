/** One bit for each block of a square of columns: column by column, from the bottom up. */
export class BlockBits {
  readonly size: number;
  /** Numbers per column. */
  readonly stride: number;
  readonly words: Uint32Array;

  constructor(size: number, height: number, words?: Uint32Array) {
    this.size = size;
    this.stride = Math.ceil(height / 32);
    this.words = words ?? new Uint32Array(size * size * this.stride);
  }

  /** Where the numbers of column (i, j) begin. */
  start(i: number, j: number): number {
    return (j * this.size + i) * this.stride;
  }
}

/** The highest set bit below `from`, or -1; with `flip` = -1, the highest one that is not set. */
export function highestBelow(words: Uint32Array, from: number, flip = 0): number {
  if (from <= 0) return -1;
  let at = (from - 1) >> 5;
  let word = (words[at] ^ flip) & (-1 >>> (31 - ((from - 1) & 31)));
  while (word === 0) {
    if (at === 0) return -1;
    at -= 1;
    word = words[at] ^ flip;
  }
  return at * 32 + 31 - Math.clz32(word);
}
