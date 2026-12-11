const HIGH = 0x5de;
const LOW = 0xece66d;
const UNIT = 0x1000000;

/** Java's random number generator, which Minecraft carves its caves with. The 48-bit state is kept in two halves. */
export class JavaRandom {
  private high = 0;
  private low = 0;

  seedWith(seed: bigint): this {
    this.high = Number((seed >> 24n) & 0xffffffn) ^ HIGH;
    this.low = Number(seed & 0xffffffn) ^ LOW;
    return this;
  }

  /** A generator seeded with `nextLong()`. */
  fork(): JavaRandom {
    const top = this.next32();
    const bottom = this.next32();
    const upper = (top - (bottom < 0 ? 1 : 0)) & 0xffff;
    const child = new JavaRandom();
    child.high = ((upper << 8) | (bottom >>> 24)) ^ HIGH;
    child.low = (bottom & 0xffffff) ^ LOW;
    return child;
  }

  nextLong(): bigint {
    return BigInt.asIntN(64, (BigInt(this.next32()) << 32n) + BigInt(this.next32()));
  }

  nextInt(bound: number): number {
    if ((bound & -bound) === bound) return Math.floor((bound * this.next31()) / 0x80000000);
    for (;;) {
      const bits = this.next31();
      const value = bits % bound;
      if (bits - value + (bound - 1) < 0x80000000) return value;
    }
  }

  nextFloat(): number {
    this.advance();
    return this.high / UNIT;
  }

  private next31(): number {
    this.advance();
    return this.high * 128 + (this.low >>> 17);
  }

  private next32(): number {
    this.advance();
    return (this.high * 256 + (this.low >>> 16)) | 0;
  }

  private advance() {
    const product = this.low * LOW + 0xb;
    this.high = (this.high * LOW + this.low * HIGH + Math.floor(product / UNIT)) % UNIT;
    this.low = product % UNIT;
  }
}
