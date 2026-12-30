/** Lays out the structures that Minecraft grows room by room: fortresses and strongholds. */
import type { JavaRandom } from '../worldgen/javaRandom.ts';
import type { Box } from '../worldgen/mineshaft.ts';

export type Side = 'north' | 'east' | 'south' | 'west';
export const SIDES: Side[] = ['north', 'east', 'south', 'west'];

/** A room, and the way that leads into it. */
export interface Room {
  kind: string;
  box: Box;
  side: Side;
  /** The lowest corner of the entrance, on the first blocks of the room. */
  entrance: [number, number, number];
}

interface Kind {
  weight: number;
  /** How many there may be, or 0 for any number. */
  limit: number;
  /** Whether there may be two in a row. */
  repeats?: boolean;
  /** Not closer to the start than this. */
  minDepth?: number;
  /** Offset and size: aside, up, ahead. */
  shapes: [number, number, number, number, number, number][];
}

interface Grown extends Room {
  depth: number;
  grow: () => void;
}

const REACH = 112;

const overlaps = (a: Box, b: Box) => a[3] >= b[0] && a[0] <= b[3] && a[4] >= b[1] && a[1] <= b[4] && a[5] >= b[2] && a[2] <= b[5];

/** The box of a room that is entered at a position. */
function boxFrom(x: number, y: number, z: number, side: Side, [aside, up, ahead, width, height, length]: Kind['shapes'][number]): Box {
  const [y0, y1] = [y + up, y + up + height - 1];
  switch (side) {
    case 'north': return [x + aside, y0, z - length + 1 + ahead, x + aside + width - 1, y1, z + ahead];
    case 'south': return [x + aside, y0, z + ahead, x + aside + width - 1, y1, z + ahead + length - 1];
    case 'west': return [x - length + 1 + ahead, y0, z + aside, x + ahead, y1, z + aside + width - 1];
    case 'east': return [x + ahead, y0, z + aside, x + ahead + length - 1, y1, z + aside + width - 1];
  }
}

/** What both kinds of structures have in common. */
class Grower {
  readonly rooms: Grown[] = [];
  readonly random: JavaRandom;
  private readonly waiting: Grown[] = [];

  constructor(random: JavaRandom) {
    this.random = random;
  }

  isFree(box: Box): boolean {
    return box[1] > 10 && !this.rooms.some(room => overlaps(room.box, box));
  }

  hit(box: Box): Grown | undefined {
    return this.rooms.find(room => overlaps(room.box, box));
  }

  /** The first shape that has room. */
  find(x: number, y: number, z: number, side: Side, shapes: Kind['shapes']): Box | undefined {
    return shapes.map(shape => boxFrom(x, y, z, side, shape)).find(box => this.isFree(box));
  }

  add(room: Grown) {
    this.rooms.push(room);
    this.waiting.push(room);
  }

  isInReach(x: number, z: number): boolean {
    const [x0, , z0] = this.rooms[0].box;
    return Math.abs(x - x0) <= REACH && Math.abs(z - z0) <= REACH;
  }

  run() {
    this.waiting.shift()?.grow();
    while (this.waiting.length > 0) this.waiting.splice(this.random.nextInt(this.waiting.length), 1)[0].grow();
  }

  move(by: number) {
    for (const { box, entrance } of this.rooms) {
      box[1] += by;
      box[4] += by;
      entrance[1] += by;
    }
  }

  get heights(): [number, number] {
    return [Math.min(...this.rooms.map(({ box }) => box[1])), Math.max(...this.rooms.map(({ box }) => box[4]))];
  }
}

type Exit = (x: number, y: number, z: number, side: Side) => void;

/** Calls `use` with the place in front of a room's wall: ahead, or at one of its sides. */
const ahead = ({ box: [x0, y0, z0, x1, , z1], side }: Room, aside: number, up: number, use: Exit) => {
  if (side === 'north') use(x0 + aside, y0 + up, z0 - 1, side);
  else if (side === 'south') use(x0 + aside, y0 + up, z1 + 1, side);
  else if (side === 'west') use(x0 - 1, y0 + up, z0 + aside, side);
  else use(x1 + 1, y0 + up, z0 + aside, side);
};
const isAlongZ = (side: Side) => side === 'north' || side === 'south';
const left = ({ box: [x0, y0, z0], side }: Room, up: number, along: number, use: Exit) =>
  (isAlongZ(side) ? use(x0 - 1, y0 + up, z0 + along, 'west') : use(x0 + along, y0 + up, z0 - 1, 'north'));
const right = ({ box: [x0, y0, z0, x1, , z1], side }: Room, up: number, along: number, use: Exit) =>
  (isAlongZ(side) ? use(x1 + 1, y0 + up, z0 + along, 'east') : use(x0 + along, y0 + up, z1 + 1, 'south'));

/** Picks kinds of rooms by weight, and counts them. */
class Choice {
  private readonly left: { name: string; kind: Kind; count: number }[];

  constructor(kinds: Record<string, Kind>) {
    this.left = Object.entries(kinds).map(([name, kind]) => ({ name, kind, count: 0 }));
  }

  /** Once there is no kind left whose number is limited, nothing more is added. */
  get isUsedUp() {
    return !this.left.some(({ kind }) => kind.limit > 0);
  }

  pick(random: JavaRandom, depth: number, last: { name: string }, make: (name: string, kind: Kind) => Grown | null): Grown | null {
    if (this.isUsedUp) return null;
    const total = this.left.reduce((sum, { kind }) => sum + kind.weight, 0);
    for (let tries = 0; tries < 5; tries += 1) {
      let at = random.nextInt(total);
      for (const entry of this.left) {
        const { name, kind } = entry;
        at -= kind.weight;
        if (at >= 0) continue;
        if (depth <= (kind.minDepth ?? -1) || (last.name === name && !kind.repeats)) break;
        const room = make(name, kind);
        if (!room) continue;
        entry.count += 1;
        last.name = name;
        if (kind.limit > 0 && entry.count >= kind.limit) this.left.splice(this.left.indexOf(entry), 1);
        return room;
      }
    }
    return null;
  }
}

const BRIDGES: Record<string, Kind> = {
  bridge: { weight: 30, limit: 0, repeats: true, shapes: [[-1, -3, 0, 5, 10, 19]] },
  bridgeCrossing: { weight: 10, limit: 4, shapes: [[-8, -3, 0, 19, 10, 19]] },
  crossing: { weight: 10, limit: 4, shapes: [[-2, 0, 0, 7, 9, 7]] },
  stairs: { weight: 10, limit: 3, shapes: [[-2, 0, 0, 7, 11, 7]] },
  throne: { weight: 5, limit: 2, shapes: [[-2, 0, 0, 7, 8, 9]] },
  entrance: { weight: 5, limit: 1, shapes: [[-5, -3, 0, 13, 14, 13]] },
};
const CASTLE: Record<string, Kind> = {
  corridor: { weight: 25, limit: 0, repeats: true, shapes: [[-1, 0, 0, 5, 7, 5]] },
  corridorCrossing: { weight: 15, limit: 5, shapes: [[-1, 0, 0, 5, 7, 5]] },
  rightTurn: { weight: 5, limit: 10, shapes: [[-1, 0, 0, 5, 7, 5]] },
  leftTurn: { weight: 5, limit: 10, shapes: [[-1, 0, 0, 5, 7, 5]] },
  corridorStairs: { weight: 10, limit: 3, repeats: true, shapes: [[-1, -7, 0, 5, 14, 10]] },
  balcony: { weight: 7, limit: 2, shapes: [[-3, 0, 0, 9, 7, 9]] },
  garden: { weight: 5, limit: 2, shapes: [[-5, -3, 0, 13, 14, 13]] },
};
const END: Kind['shapes'] = [[-1, -3, 0, 5, 10, 8]];

export function fortressRooms(random: JavaRandom, chunkX: number, chunkZ: number): Room[] {
  const grower = new Grower(random);
  const outside = new Choice(BRIDGES);
  const inside = new Choice(CASTLE);
  const last = { name: '' };
  const [x0, z0] = [chunkX * 16 + 2, chunkZ * 16 + 2];

  const exitsOf = (room: Grown) => {
    const go = (isCastle: boolean): Exit => (x, y, z, side) => extend(x, y, z, side, room.depth, isCastle);
    switch (room.kind) {
      case 'bridge': ahead(room, 1, 3, go(false)); break;
      case 'bridgeCrossing': ahead(room, 8, 3, go(false)); left(room, 3, 8, go(false)); right(room, 3, 8, go(false)); break;
      case 'crossing': ahead(room, 2, 0, go(false)); left(room, 0, 2, go(false)); right(room, 0, 2, go(false)); break;
      case 'stairs': right(room, 6, 2, go(false)); break;
      case 'entrance': ahead(room, 5, 3, go(true)); break;
      case 'corridor':
      case 'corridorStairs': ahead(room, 1, 0, go(true)); break;
      case 'corridorCrossing': ahead(room, 1, 0, go(true)); left(room, 0, 1, go(true)); right(room, 0, 1, go(true)); break;
      case 'rightTurn': right(room, 0, 1, go(true)); break;
      case 'leftTurn': left(room, 0, 1, go(true)); break;
      case 'balcony': {
        const along = room.side === 'west' || room.side === 'north' ? 5 : 1;
        left(room, 0, along, go(random.nextInt(8) > 0));
        right(room, 0, along, go(random.nextInt(8) > 0));
        break;
      }
      case 'garden': ahead(room, 5, 3, go(true)); ahead(room, 5, 11, go(true)); break;
      default:
    }
  };
  const make = (kind: string, box: Box, side: Side, entrance: Room['entrance'], depth: number): Grown => {
    const room: Grown = { kind, box, side, entrance, depth, grow: () => exitsOf(room) };
    return room;
  };
  const end = (x: number, y: number, z: number, side: Side, depth: number): Grown | null => {
    const box = grower.find(x, y, z, side, END);
    if (!box) return null;
    random.nextInt(2); // what its ragged end looks like
    return make('end', box, side, [x, y, z], depth);
  };
  const extend = (x: number, y: number, z: number, side: Side, parentDepth: number, isCastle: boolean) => {
    if (!grower.isInReach(x, z)) {
      end(x, y, z, side, parentDepth);
      return;
    }
    const depth = parentDepth + 1;
    const room = (depth > 30 ? null : (isCastle ? inside : outside).pick(random, depth, last, (name, { shapes }) => {
      const box = grower.find(x, y, z, side, shapes);
      if (!box) return null;
      if (name === 'rightTurn' || name === 'leftTurn') random.nextInt(3);
      return make(name, box, side, [x, y, z], depth);
    })) ?? end(x, y, z, side, depth);
    if (room) grower.add(room);
  };

  const side = SIDES[random.nextInt(4)];
  grower.add(make('bridgeCrossing', [x0, 64, z0, x0 + 18, 73, z0 + 18], side, [x0 + 8, 67, z0 + 8], 0));
  grower.run();
  const [low, high] = grower.heights;
  const span = 23 - (high - low + 1);
  grower.move((span > 1 ? 48 + random.nextInt(span) : 48) - low);
  return grower.rooms;
}

const ROOMS: Record<string, Kind> = {
  straight: { weight: 40, limit: 0, shapes: [[-1, -1, 0, 5, 5, 7]] },
  prison: { weight: 5, limit: 5, shapes: [[-1, -1, 0, 9, 5, 11]] },
  leftTurn: { weight: 20, limit: 0, shapes: [[-1, -1, 0, 5, 5, 5]] },
  rightTurn: { weight: 20, limit: 0, shapes: [[-1, -1, 0, 5, 5, 5]] },
  crossing: { weight: 10, limit: 6, shapes: [[-4, -1, 0, 11, 7, 11]] },
  straightStairs: { weight: 5, limit: 5, shapes: [[-1, -7, 0, 5, 11, 8]] },
  stairs: { weight: 5, limit: 5, shapes: [[-1, -7, 0, 5, 11, 5]] },
  fiveCrossing: { weight: 5, limit: 4, shapes: [[-4, -3, 0, 10, 9, 11]] },
  chest: { weight: 5, limit: 4, shapes: [[-1, -1, 0, 5, 5, 7]] },
  library: { weight: 10, limit: 2, minDepth: 4, shapes: [[-4, -1, 0, 14, 11, 15], [-4, -1, 0, 14, 6, 15]] },
  portal: { weight: 20, limit: 1, minDepth: 5, shapes: [[-4, -1, 0, 11, 8, 16]] },
};

/** With a generator for each try, as Minecraft starts again until there is a room with a portal. */
export function strongholdRooms(randomFor: (attempt: number) => JavaRandom, chunkX: number, chunkZ: number, seaLevel: number, minY: number): Room[] {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const random = randomFor(attempt);
    const grower = new Grower(random);
    const choice = new Choice(ROOMS);
    const last = { name: '' };
    const flip = () => random.nextInt(2) === 1;
    let isFirst = true;

    const make = (kind: string, box: Box, side: Side, entrance: Room['entrance'], depth: number): Grown => {
      const room: Grown = { kind, box, side, entrance, depth, grow: () => {} };
      const go: Exit = (x, y, z, to) => extend(x, y, z, to, depth);
      // Which door it has.
      if (kind !== 'portal' && kind !== 'start') random.nextInt(5);
      switch (kind) {
        case 'straight': {
          const hasLeft = !flip();
          const hasRight = !flip();
          room.grow = () => { ahead(room, 1, 1, go); if (hasLeft) left(room, 1, 2, go); if (hasRight) right(room, 1, 2, go); };
          break;
        }
        case 'start':
        case 'prison':
        case 'chest':
        case 'stairs':
        case 'straightStairs': room.grow = () => ahead(room, 1, 1, go); break;
        case 'leftTurn': room.grow = () => (side === 'north' || side === 'east' ? left : right)(room, 1, 1, go); break;
        case 'rightTurn': room.grow = () => (side === 'north' || side === 'east' ? right : left)(room, 1, 1, go); break;
        case 'crossing':
          random.nextInt(5);
          room.grow = () => { ahead(room, 4, 1, go); left(room, 1, 4, go); right(room, 1, 4, go); };
          break;
        case 'fiveCrossing': {
          const [leftLow, leftHigh, rightLow, rightHigh] = [flip(), flip(), flip(), random.nextInt(3) > 0];
          const [low, high] = side === 'west' || side === 'north' ? [5, 3] : [3, 5];
          room.grow = () => {
            ahead(room, 5, 1, go);
            if (leftLow) left(room, low, 1, go);
            if (leftHigh) left(room, high, 7, go);
            if (rightLow) right(room, low, 1, go);
            if (rightHigh) right(room, high, 7, go);
          };
          break;
        }
        default:
      }
      return room;
    };
    const filler = (x: number, y: number, z: number, side: Side, depth: number): Grown | null => {
      const boxOf = (length: number) => boxFrom(x, y, z, side, [-1, -1, 0, 5, 5, length]);
      const box = boxOf(4);
      const other = grower.hit(box);
      if (!other || other.box[1] !== box[1]) return null;
      for (const length of [2, 1]) {
        if (overlaps(other.box, boxOf(length))) continue;
        const found = boxOf(length + 1);
        return found[1] > 1 ? { kind: 'filler', box: found, side, entrance: [x, y, z], depth, grow: () => {} } : null;
      }
      return null;
    };
    const extend = (x: number, y: number, z: number, side: Side, parentDepth: number) => {
      if (parentDepth > 50 || !grower.isInReach(x, z)) return;
      const depth = parentDepth + 1;
      const tryKind = (name: string, { shapes }: Kind) => {
        const box = grower.find(x, y, z, side, shapes);
        return box ? make(name, box, side, [x, y, z], depth) : null;
      };
      let room: Grown | null = null;
      if (isFirst) {
        isFirst = false;
        room = tryKind('fiveCrossing', ROOMS.fiveCrossing);
      }
      if (!room) {
        if (choice.isUsedUp) return;
        room = choice.pick(random, depth, last, tryKind) ?? filler(x, y, z, side, depth);
      }
      if (room) grower.add(room);
    };

    const [x0, z0] = [chunkX * 16 + 2, chunkZ * 16 + 2];
    grower.add(make('start', [x0, 64, z0, x0 + 4, 74, z0 + 4], SIDES[random.nextInt(4)], [x0 + 1, 71, z0 + 1], 0));
    grower.run();
    const [low, high] = grower.heights;
    let top = high - low + 1 + minY + 1;
    if (top < seaLevel - 10) top += random.nextInt(seaLevel - 10 - top);
    grower.move(top - high);
    if (grower.rooms.some(({ kind }) => kind === 'portal')) return grower.rooms;
  }
  return [];
}
