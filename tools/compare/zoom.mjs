/**
 * Since 26.4.1 worlds hold a biome for every block, with frayed edges, while older ones hold one per 4 × 4 × 4 blocks and
 * fray the edges when asked. The program shows the latter, so this finds out which of these cells the biome of a block is from.
 */
import { createHash } from 'node:crypto';

const long = value => BigInt.asIntN(64, value);

/** Returns a function that gives the cell of a block as [x, y, z]. */
export function cellFinder(seed) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(seed));
  const secret = createHash('sha256').update(bytes).digest().readBigInt64LE(0);
  const mix = (state, more) => long(state * (state * 6364136223846793005n + 1442695040888963407n) + more);
  const offsetOf = state => (Number((state >> 24n) & 1023n) / 1024 - 0.5) * 0.9;
  const known = new Map();
  const offsets = (x, y, z) => {
    const key = (x + 2 ** 20) * 2 ** 31 + (z + 2 ** 20) * 2 ** 10 + y + 512;
    let own = known.get(key);
    if (!own) {
      let state = secret;
      for (const part of [x, y, z, x, y, z]) state = mix(state, BigInt(part));
      own = [offsetOf(state)];
      for (let i = 0; i < 2; i += 1) own.push(offsetOf(state = mix(state, secret)));
      known.set(key, own);
    }
    return own;
  };
  return (x, y, z) => {
    const [cx, cy, cz] = [x, y, z].map(n => (n - 2) >> 2);
    const [fx, fy, fz] = [x, y, z].map(n => ((n - 2) & 3) / 4);
    let best = null;
    let least = Infinity;
    for (let i = 0; i < 8; i += 1) {
      const [dx, dy, dz] = [i >> 2, (i >> 1) & 1, i & 1];
      const [ox, oy, oz] = offsets(cx + dx, cy + dy, cz + dz);
      const distance = (fx - dx + ox) ** 2 + (fy - dy + oy) ** 2 + (fz - dz + oz) ** 2;
      if (distance < least) { least = distance; best = [cx + dx, cy + dy, cz + dz]; }
    }
    return best;
  };
}
