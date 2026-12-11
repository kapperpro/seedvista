/** Java's String.hashCode(). */
export function javaStringHashCode(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  }
  return hash;
}

const LONG_MIN = -(2n ** 63n);
const LONG_MAX = 2n ** 63n - 1n;

/** Same rule as Minecraft: text that parses as a signed 64-bit integer is used as is, other text is hashed. */
export function parseSeed(input: string): bigint {
  const text = input.trim();
  if (/^[+-]?\d+$/.test(text)) {
    const value = BigInt(text.replace(/^\+/, ''));
    if (value >= LONG_MIN && value <= LONG_MAX) return value;
  }
  return BigInt(javaStringHashCode(text));
}

export function randomSeed(): string {
  return crypto.getRandomValues(new BigInt64Array(1))[0].toString();
}
