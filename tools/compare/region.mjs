/** Reads chunks as Minecraft saves them. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function readNbt(buffer) {
  let at = 0;
  const text = () => {
    const length = buffer.readUInt16BE(at);
    at += 2 + length;
    return buffer.toString('utf8', at - length, at);
  };
  const move = (bytes, value) => { at += bytes; return value; };
  const read = type => {
    switch (type) {
      case 1: return move(1, buffer.readInt8(at));
      case 2: return move(2, buffer.readInt16BE(at));
      case 3: return move(4, buffer.readInt32BE(at));
      case 4: return move(8, buffer.readBigInt64BE(at));
      case 5: return move(4, buffer.readFloatBE(at));
      case 6: return move(8, buffer.readDoubleBE(at));
      case 7: { const n = read(3); return move(n, buffer.subarray(at, at + n)); }
      case 8: return text();
      case 9: {
        const of = read(1);
        const n = read(3);
        // In lists of mixed things, everything but compounds is wrapped in one with an empty name.
        return Array.from({ length: Math.max(0, n) }, () => { const value = read(of); return of === 10 && '' in value ? value[''] : value; });
      }
      case 10: {
        const result = {};
        for (let of = read(1); of !== 0; of = read(1)) { const name = text(); result[name] = read(of); }
        return result;
      }
      case 11: { const n = read(3); return Array.from({ length: n }, () => read(3)); }
      // Pairs of 32 bits, high ones first.
      case 12: { const n = read(3); const words = new Uint32Array(n * 2); for (let i = 0; i < n * 2; i += 1) words[i] = buffer.readUInt32BE(at + i * 4); return move(n * 8, words); }
      default: throw new Error(`Unknown NBT type ${type}`);
    }
  };
  const type = read(1);
  text();
  return read(type);
}

const files = new Map();

/** A chunk, or null if it is not there. */
export function readChunk(folder, cx, cz) {
  const file = path.join(folder, `r.${cx >> 5}.${cz >> 5}.mca`);
  let region = files.get(file);
  if (region === undefined) files.set(file, region = fs.existsSync(file) ? fs.readFileSync(file) : null);
  if (!region || region.length < 8192) return null;
  const entry = region.readUInt32BE(((cx & 31) + (cz & 31) * 32) * 4);
  if (entry === 0) return null;
  const start = (entry >>> 8) * 4096;
  if (start + 5 > region.length) return null;
  const length = region.readUInt32BE(start);
  const kind = region[start + 4];
  const data = region.subarray(start + 5, start + 4 + length);
  if (kind !== 2 && kind !== 1 && kind !== 3) throw new Error(`Chunk ${cx}, ${cz} is compressed in an unknown way (${kind})`);
  const chunk = readNbt(kind === 2 ? zlib.inflateSync(data) : kind === 1 ? zlib.gunzipSync(data) : data);
  // Written in small letters since 26.3.
  chunk.Status ??= chunk.status;
  return chunk;
}

export const forget = () => files.clear();

/** Calls `use(index, entry)` for each entry of a palette with numbers. */
export function unpack({ palette, data }, count, leastBits, use) {
  if (!data || palette.length === 1) {
    for (let i = 0; i < count; i += 1) use(i, 0);
    return;
  }
  const bits = Math.max(leastBits, Math.ceil(Math.log2(palette.length)));
  const each = Math.floor(64 / bits);
  const mask = 2 ** bits - 1;
  for (let i = 0; i < count; i += 1) {
    const long = Math.floor(i / each) * 2;
    const shift = (i % each) * bits;
    const [high, low] = [data[long], data[long + 1]];
    const value = shift >= 32 ? high >>> (shift - 32) : shift === 0 ? low : (low >>> shift) | (shift + bits > 32 ? high << (32 - shift) : 0);
    use(i, value & mask);
  }
}
