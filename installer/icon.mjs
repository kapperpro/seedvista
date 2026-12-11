/** Draws the program's icon: a block of grass. */
import zlib from 'node:zlib';

const SIDE = 8;
const noise = (a, b, c) => {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 974711);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
};
const GRASS = [104, 176, 64];
const DIRT = [134, 96, 67];

/** Color of a spot of the icon, both coordinates from 0 to 1, or null outside. */
function colorAt(x, y) {
  // From the middle of the block: along the edges to the right and to the left, and down.
  const [half, rise] = [0.45, 0.235];
  const a = (x - 0.5) / half;
  const up = (0.5 - y) / rise;
  const faces = [
    { u: (up + a) / 2, v: (up - a) / 2, shade: 1, face: 0 }, // top, from the middle to the back
    { u: -a, v: (y - 0.5 - a * rise) / (2 * rise), shade: 0.82, face: 1 }, // left
    { u: a, v: (y - 0.5 + a * rise) / (2 * rise), shade: 0.62, face: 2 }, // right
  ];
  for (const { u, v, shade, face } of faces) {
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
    const [i, j] = [Math.floor(u * SIDE), Math.floor(v * SIDE)];
    const isGrass = face === 0 || j < 2 || (j === 2 && noise(i, face, 5) < 0.5);
    const light = shade * (0.86 + 0.28 * noise(i, j, face));
    return (isGrass ? GRASS : DIRT).map(value => Math.min(255, value * light));
  }
  return null;
}

/** RGBA, from the top down. */
function draw(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const fine = 4;
  for (let at = 0; at < size * size; at += 1) {
    const sum = [0, 0, 0];
    let hits = 0;
    for (let n = 0; n < fine * fine; n += 1) {
      const color = colorAt((at % size + ((n % fine) + 0.5) / fine) / size, (Math.floor(at / size) + (Math.floor(n / fine) + 0.5) / fine) / size);
      if (!color) continue;
      hits += 1;
      color.forEach((value, c) => { sum[c] += value; });
    }
    if (hits > 0) pixels.set([...sum.map(value => Math.round(value / hits)), Math.round((255 * hits) / (fine * fine))], at * 4);
  }
  return pixels;
}

function png(size, pixels) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: size }, (_, y) => Buffer.concat([Buffer.of(0), pixels.subarray(y * size * 4, (y + 1) * size * 4)])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** As in old icons: from the bottom up, in BGRA, followed by an unused mask. */
function bitmap(size, pixels) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const body = Buffer.alloc(size * size * 4);
  for (let at = 0; at < size * size; at += 1) {
    const from = ((size - 1 - Math.floor(at / size)) * size + (at % size)) * 4;
    body.set([pixels[from + 2], pixels[from + 1], pixels[from], pixels[from + 3]], at * 4);
  }
  return Buffer.concat([header, body, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

/** An .ico file. */
export function icon() {
  const images = [16, 24, 32, 48, 64, 256].map(size => {
    const pixels = draw(size);
    return { size, data: size === 256 ? png(size, pixels) : bitmap(size, pixels) };
  });
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + i * 16;
    header.set([size & 255, size & 255, 0, 0, 1, 0, 32, 0], at);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
}
