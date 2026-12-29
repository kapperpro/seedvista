import type { JavaRandom } from './javaRandom.ts';

/** Lowest X, Y and Z, then highest, all inclusive. */
export type Box = [number, number, number, number, number, number];

type Direction = 'north' | 'south' | 'west' | 'east';

const isAlongZ = (direction: Direction) => direction === 'north' || direction === 'south';

/** A box ahead of a position, `length` blocks long. Its sides are given relative to that position. */
function boxAhead([x, y, z]: [number, number, number], direction: Direction, left: number, right: number, bottom: number, top: number, length: number): Box {
  switch (direction) {
    case 'north': return [x + left, y + bottom, z - length, x + right, y + top, z];
    case 'south': return [x + left, y + bottom, z, x + right, y + top, z + length];
    case 'west': return [x - length, y + bottom, z + left, x, y + top, z + right];
    case 'east': return [x, y + bottom, z + left, x + length, y + top, z + right];
  }
}

const overlaps = (a: Box, b: Box) => a[3] >= b[0] && a[0] <= b[3] && a[5] >= b[2] && a[2] <= b[5] && a[4] >= b[1] && a[1] <= b[4];

const MAX_DEPTH = 8;
const REACH = 80;

/** Lays out the tunnels of a mineshaft like Minecraft does, before it moves them up or down. */
export function mineshaftPieces(random: JavaRandom, x: number, z: number): Box[] {
  const room: Box = [x, 50, z, x + 7 + random.nextInt(6), 54 + random.nextInt(6), z + 7 + random.nextInt(6)];
  const pieces = [room];

  const find = (at: [number, number, number], direction: Direction, options: Iterable<[number, number, number, number, number]>): Box | null => {
    for (const option of options) {
      const box = boxAhead(at, direction, ...option);
      if (!pieces.some(piece => overlaps(piece, box))) return box;
    }
    return null;
  };

  const add = (px: number, py: number, pz: number, direction: Direction, parentDepth: number) => {
    if (parentDepth > MAX_DEPTH || Math.abs(px - room[0]) > REACH || Math.abs(pz - room[2]) > REACH) return;
    const at: [number, number, number] = [px, py, pz];
    const kind = random.nextInt(100);
    const depth = parentDepth + 1;
    if (kind >= 80) {
      const box = find(at, direction, [[-1, 3, 0, random.nextInt(4) === 0 ? 6 : 2, 4]]);
      if (!box) return;
      pieces.push(box);
      addCrossing(box, direction, depth);
    } else if (kind >= 70) {
      const box = find(at, direction, [[0, 2, -5, 2, 8]]);
      if (!box) return;
      pieces.push(box);
      const [x0, y0, z0, x1, , z1] = box;
      if (direction === 'north') add(x0, y0, z0 - 1, direction, depth);
      else if (direction === 'south') add(x0, y0, z1 + 1, direction, depth);
      else if (direction === 'west') add(x0 - 1, y0, z0, direction, depth);
      else add(x1 + 1, y0, z0, direction, depth);
    } else {
      const sections = random.nextInt(3) + 2;
      const box = find(at, direction, Array.from({ length: sections }, (_, i) => [0, 2, 0, 2, (sections - i) * 5 - 1]));
      if (!box) return;
      // Whether it has rails, and spiders.
      if (random.nextInt(3) !== 0) random.nextInt(23);
      pieces.push(box);
      addCorridor(box, direction, depth);
    }
  };

  const addCrossing = ([x0, y0, z0, x1, y1, z1]: Box, direction: Direction, depth: number) => {
    if (direction !== 'south') add(x0 + 1, y0, z0 - 1, 'north', depth);
    if (direction !== 'north') add(x0 + 1, y0, z1 + 1, 'south', depth);
    if (direction !== 'east') add(x0 - 1, y0, z0 + 1, 'west', depth);
    if (direction !== 'west') add(x1 + 1, y0, z0 + 1, 'east', depth);
    if (y1 - y0 + 1 <= 3) return;
    const flip = () => random.nextInt(2) === 1;
    if (flip()) add(x0 + 1, y0 + 4, z0 - 1, 'north', depth);
    if (flip()) add(x0 - 1, y0 + 4, z0 + 1, 'west', depth);
    if (flip()) add(x1 + 1, y0 + 4, z0 + 1, 'east', depth);
    if (flip()) add(x0 + 1, y0 + 4, z1 + 1, 'south', depth);
  };

  const addCorridor = ([x0, y0, z0, x1, , z1]: Box, direction: Direction, depth: number) => {
    const turn = random.nextInt(4);
    const y = y0 - 1 + random.nextInt(3);
    if (isAlongZ(direction)) {
      const end = direction === 'north' ? z0 : z1 - 3;
      if (turn <= 1) add(x0, y, direction === 'north' ? z0 - 1 : z1 + 1, direction, depth);
      else if (turn === 2) add(x0 - 1, y, end, 'west', depth);
      else add(x1 + 1, y, end, 'east', depth);
    } else {
      const end = direction === 'west' ? x0 : x1 - 3;
      if (turn <= 1) add(direction === 'west' ? x0 - 1 : x1 + 1, y, z0, direction, depth);
      else if (turn === 2) add(end, y, z0 - 1, 'north', depth);
      else add(end, y, z1 + 1, 'south', depth);
    }
    if (depth >= MAX_DEPTH) return;
    if (isAlongZ(direction)) {
      for (let at = z0 + 3; at + 3 <= z1; at += 5) {
        const side = random.nextInt(5);
        if (side === 0) add(x0 - 1, y0, at, 'west', depth + 1);
        else if (side === 1) add(x1 + 1, y0, at, 'east', depth + 1);
      }
    } else {
      for (let at = x0 + 3; at + 3 <= x1; at += 5) {
        const side = random.nextInt(5);
        if (side === 0) add(at, y0, z0 - 1, 'north', depth + 1);
        else if (side === 1) add(at, y0, z1 + 1, 'south', depth + 1);
      }
    }
  };

  const [x0, y0, z0, x1, y1, z1] = room;
  const rise = Math.max(1, y1 - y0 + 1 - 4);
  const exits = (span: number, use: (offset: number, y: number) => void) => {
    for (let offset = 0; offset < span; offset += 4) {
      offset += random.nextInt(span);
      if (offset + 3 > span) break;
      use(offset, y0 + random.nextInt(rise) + 1);
    }
  };
  exits(x1 - x0 + 1, (offset, y) => add(x0 + offset, y, z0 - 1, 'north', 0));
  exits(x1 - x0 + 1, (offset, y) => add(x0 + offset, y, z1 + 1, 'south', 0));
  exits(z1 - z0 + 1, (offset, y) => add(x0 - 1, y, z0 + offset, 'west', 0));
  exits(z1 - z0 + 1, (offset, y) => add(x1 + 1, y, z0 + offset, 'east', 0));

  return pieces;
}

/** The box around all pieces, which decides how high Minecraft puts a mineshaft. */
export function mineshaftBounds(random: JavaRandom, x: number, z: number): Box {
  return mineshaftPieces(random, x, z).reduce((all, piece) => all.map((value, i) => (i < 3 ? Math.min : Math.max)(value, piece[i])) as Box);
}
