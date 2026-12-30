/**
 * Structures that Minecraft builds block by block in its code, instead of from files. They stand where Minecraft puts
 * them and are as large, but what they are made of is a simple model of our own.
 */
import { JavaRandom } from '../worldgen/javaRandom.ts';
import type { Box } from '../worldgen/mineshaft.ts';
import type { Position } from '../worldgen/structureData.ts';
import type { StructureStart } from '../worldgen/structures.ts';
import type { Ground } from './assemble.ts';
import { parseState } from './blockState.ts';
import type { Grid } from './Grid.ts';
import { fortressRooms, SIDES, strongholdRooms, type Room, type Side } from './tunnels.ts';

/** Fills boxes in a grid, in the coordinates of a piece: X aside, Z ahead of its entrance. */
class Pen {
  private readonly grid: Grid;
  private readonly box: Box;
  private readonly side: Side;

  constructor(grid: Grid, box: Box, side: Side) {
    this.grid = grid;
    this.box = box;
    this.side = side;
  }

  private place(x: number, z: number): [number, number] {
    const [x0, , z0, x1, , z1] = this.box;
    switch (this.side) {
      case 'north': return [x0 + x, z1 - z];
      case 'south': return [x0 + x, z0 + z];
      case 'west': return [x1 - z, z0 + x];
      case 'east': return [x0 + z, z0 + x];
    }
  }

  /** `block` is a state, or empty to remove what is there. */
  fill(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, block: string) {
    const number = block ? this.grid.numberOf(parseState(block)) : 0;
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const [wx, wz] = this.place(x, z);
        for (let y = y0; y <= y1; y += 1) this.grid.set(wx, this.box[1] + y, wz, number);
      }
    }
  }

  /** Walls, floor and ceiling around an empty room. */
  room(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, block: string) {
    this.fill(x0, y0, z0, x1, y1, z1, block);
    this.fill(x0 + 1, y0 + 1, z0 + 1, x1 - 1, y1 - 1, z1 - 1, '');
  }
}

export interface Built {
  boxes: Box[];
  build(grid: Grid): void;
}

type Maker = (start: StructureStart, ground: Ground, chunkX: number, chunkZ: number) => Built;

/** A structure of a single piece, whose first number says which way it faces. */
function single(random: JavaRandom, chunkX: number, chunkZ: number, [width, height, depth]: [number, number, number], y = 64): { side: Side; box: Box } {
  const side = SIDES[random.nextInt(4)];
  const [dx, dz] = side === 'north' || side === 'south' ? [width, depth] : [depth, width];
  const [x, z] = [chunkX * 16, chunkZ * 16];
  return { side, box: [x, y, z, x + dx - 1, y + height - 1, z + dz - 1] };
}

function heightsIn([x0, , z0, x1, , z1]: Box, ground: Ground): number[] {
  const heights: number[] = [];
  for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) heights.push(ground.roughHeightAt(x, z, true));
  return heights;
}

const atHeight = ([x0, y0, z0, x1, y1, z1]: Box, y: number): Box => [x0, y, z0, x1, y + y1 - y0, z1];
const average = (values: number[]) => Math.floor(values.reduce((sum, value) => sum + value, 0) / values.length);

const desertPyramid: Maker = ({ random }, ground, chunkX, chunkZ) => {
  const { side, box } = single(random, chunkX, chunkZ, [21, 15, 21]);
  return {
    boxes: [box],
    build(grid) {
      const pen = new Pen(grid, atHeight(box, Math.min(...heightsIn(box, ground)) - random.nextInt(3)), side);
      const wall = 'sandstone';
      const trim = 'cut_sandstone';
      const accent = 'orange_terracotta';
      pen.fill(0, -4, 0, 20, 0, 20, wall);
      for (let step = 1; step <= 9; step += 1) {
        pen.fill(step, step, step, 20 - step, step, 20 - step, wall);
        pen.fill(step + 1, step, step + 1, 19 - step, step, 19 - step, '');
      }
      pen.fill(9, 10, 9, 11, 10, 11, trim);
      for (const x of [0, 16]) {
        pen.room(x, 0, 0, x + 4, 9, 4, wall);
        pen.fill(x + 1, 10, 1, x + 3, 10, 3, wall);
        pen.fill(x + 2, 10, 2, x + 2, 10, 2, trim);
        pen.fill(x + 1, 3, 0, x + 3, 7, 0, trim);
        pen.fill(x + 2, 4, 0, x + 2, 6, 0, accent);
        pen.fill(x + 1, 5, 0, x + 3, 5, 0, accent);
      }
      pen.fill(8, 1, 0, 12, 5, 3, wall);
      pen.fill(9, 5, 0, 11, 5, 0, accent);
      pen.fill(9, 1, 0, 11, 3, 5, '');
      for (const [x, z] of [[10, 8], [10, 12], [8, 10], [12, 10], [9, 9], [11, 9], [9, 11], [11, 11]]) pen.fill(x, 0, z, x, 0, z, accent);
      pen.fill(10, 0, 10, 10, 0, 10, 'blue_terracotta');
      pen.room(8, -14, 8, 12, -4, 12, trim);
      pen.fill(9, -13, 9, 11, -1, 11, '');
      pen.fill(10, -13, 10, 10, -13, 10, 'stone_pressure_plate');
      for (const [x, z] of [[8, 10], [12, 10], [10, 8], [10, 12]]) pen.fill(x, -13, z, x, -13, z, 'chest');
    },
  };
};

const jungleTemple: Maker = ({ random }, ground, chunkX, chunkZ) => {
  const { side, box } = single(random, chunkX, chunkZ, [12, 10, 15]);
  return {
    boxes: [box],
    build(grid) {
      const pen = new Pen(grid, atHeight(box, average(heightsIn(box, ground))), side);
      const [wall, old] = ['cobblestone', 'mossy_cobblestone'];
      pen.fill(0, -4, 0, 11, 0, 14, old);
      pen.room(1, 0, 2, 10, 4, 12, wall);
      pen.fill(1, 1, 2, 10, 1, 12, old);
      pen.fill(2, 1, 3, 9, 3, 11, '');
      pen.room(2, 4, 3, 9, 8, 11, old);
      pen.fill(2, 6, 3, 9, 6, 11, wall);
      pen.fill(3, 5, 4, 8, 7, 10, '');
      pen.fill(3, 9, 4, 8, 9, 10, wall);
      pen.fill(5, 1, 0, 6, 3, 2, '');
      pen.fill(4, 1, 0, 4, 3, 1, wall);
      pen.fill(7, 1, 0, 7, 3, 1, wall);
      for (const z of [5, 9]) for (const x of [2, 9]) pen.fill(x, 6, z, x, 7, z, '');
      for (const x of [4, 7]) pen.fill(x, 6, 3, x, 7, 3, '');
      for (const x of [1, 10]) for (const z of [3, 7, 11]) pen.fill(x, 5, z, x, 5, z, old);
    },
  };
};

const swampHut: Maker = ({ random }, ground, chunkX, chunkZ) => {
  const { side, box } = single(random, chunkX, chunkZ, [7, 7, 9]);
  return {
    boxes: [box],
    build(grid) {
      const placed = atHeight(box, average(heightsIn(box, ground)));
      const pen = new Pen(grid, placed, side);
      const [wall, post, fence] = ['spruce_planks', 'oak_log[axis=y]', 'oak_fence'];
      pen.fill(1, 1, 1, 5, 1, 7, wall);
      pen.room(1, 1, 2, 5, 4, 7, wall);
      pen.fill(0, 4, 0, 6, 4, 8, 'spruce_slab[type=bottom]');
      pen.fill(1, 4, 1, 5, 4, 7, wall);
      for (const [x, z] of [[1, 2], [5, 2], [1, 7], [5, 7]]) pen.fill(x, -5, z, x, 3, z, post);
      for (const x of [1, 5]) pen.fill(x, 2, 1, x, 3, 1, fence);
      pen.fill(3, 2, 2, 3, 3, 2, '');
      pen.fill(1, 3, 4, 1, 3, 5, '');
      pen.fill(5, 3, 4, 5, 3, 5, '');
      pen.fill(3, 2, 6, 3, 2, 6, 'crafting_table');
      pen.fill(4, 2, 6, 4, 2, 6, 'cauldron');
    },
  };
};

const monument: Maker = ({ random }, _ground, chunkX, chunkZ) => {
  const [x, z] = [chunkX * 16 - 29, chunkZ * 16 - 29];
  const side = SIDES[random.nextInt(4)];
  const box: Box = [x, 39, z, x + 57, 61, z + 57];
  return {
    boxes: [box],
    build(grid) {
      const pen = new Pen(grid, box, side);
      const [wall, trim, dark, light] = ['prismarine', 'prismarine_bricks', 'dark_prismarine', 'sea_lantern'];
      pen.fill(0, 0, 0, 57, 0, 57, wall);
      for (const [x0, z0] of [[0, 0], [50, 0], [0, 50], [50, 50], [0, 25], [50, 25], [25, 50]]) {
        pen.fill(x0, 1, z0, x0 + 7, 3, z0 + 7, trim);
        pen.fill(x0 + 1, 4, z0 + 1, x0 + 6, 4, z0 + 6, wall);
        pen.fill(x0 + 3, 5, z0 + 3, x0 + 4, 5, z0 + 4, light);
      }
      // Two wings, and the main part with three steps between them.
      for (const x0 of [3, 38]) {
        pen.room(x0, 1, 6, x0 + 16, 8, 28, trim);
        pen.fill(x0 + 2, 8, 8, x0 + 14, 8, 26, wall);
        for (const z0 of [10, 17, 24]) pen.fill(x0 + 7, 9, z0, x0 + 9, 9, z0 + 1, dark);
        pen.fill(x0 + 5, 2, 6, x0 + 11, 5, 6, '');
      }
      pen.room(9, 1, 22, 48, 8, 50, trim);
      pen.room(14, 8, 26, 43, 13, 46, trim);
      pen.room(20, 13, 30, 37, 18, 42, trim);
      pen.fill(24, 18, 33, 33, 20, 39, dark);
      pen.fill(27, 21, 35, 30, 21, 37, light);
      pen.fill(9, 8, 22, 48, 8, 22, dark);
      pen.fill(14, 13, 26, 43, 13, 26, dark);
      for (let at = 11; at <= 46; at += 5) pen.fill(at, 1, 21, at + 1, 8, 21, wall);
      pen.fill(25, 1, 20, 32, 6, 22, '');
      for (const at of [24, 33]) pen.fill(at, 1, 14, at, 9, 20, trim);
      pen.fill(24, 8, 14, 33, 9, 20, trim);
      for (const at of [17, 40]) for (const y of [4, 10]) pen.fill(at, y, y === 4 ? 22 : 26, at, y, y === 4 ? 22 : 26, light);
    },
  };
};

const buriedTreasure: Maker = (_start, ground, chunkX, chunkZ) => {
  const [x, z] = [chunkX * 16 + 9, chunkZ * 16 + 9];
  return {
    boxes: [[x, 90, z, x, 90, z]],
    build(grid) {
      new Pen(grid, [x, ground.heightAt(x, z, false) - 3, z, x, 0, z], 'south').fill(0, 0, 0, 0, 0, 0, 'chest');
    },
  };
};

/** Mansions differ in size; this is the smallest that Minecraft makes, with its entrance where it belongs. */
const mansion: Maker = ({ first }) => {
  const { corner: [x, y, z], rotation } = first!;
  const [side, x0, z0, dx, dz] = ([
    ['west', -51, -19, 62, 60], ['north', -41, -51, 60, 62], ['east', -11, -41, 62, 60], ['south', -19, -11, 60, 62],
  ] as const)[rotation];
  const box: Box = [x + x0, y, z + z0, x + x0 + dx, y + 30, z + z0 + dz];
  const isFlipped = side === 'west' || side === 'south';
  return {
    boxes: [box],
    build(grid) {
      const pen = new Pen(grid, box, side);
      const fill = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, block: string) =>
        (isFlipped ? pen.fill(60 - bx, ay, az, 60 - ax, by, bz, block) : pen.fill(ax, ay, az, bx, by, bz, block));
      const [post, wall, base, floor, glass] = ['dark_oak_log[axis=y]', 'birch_planks', 'cobblestone', 'dark_oak_planks', 'glass'];
      const house = (ax: number, az: number, bx: number, bz: number, storeys: number) => {
        const top = storeys * 8 - 1;
        fill(ax, -8, az, bx, 0, bz, base);
        fill(ax, 1, az, bx, top, bz, wall);
        fill(ax + 1, 1, az + 1, bx - 1, top, bz - 1, '');
        for (let storey = 1; storey <= storeys; storey += 1) fill(ax, storey * 8 - 1, az, bx, storey * 8 - 1, bz, floor);
        const posts = (from: number, to: number, use: (at: number, width: number, y0: number, y1: number, block: string) => void) => {
          for (let at = from; at <= to; at += 8) {
            use(at, 0, 1, top, post);
            for (let storey = 0; storey < storeys && at + 6 <= to; storey += 1) use(at + 3, 2, storey * 8 + 3, storey * 8 + 5, glass);
          }
        };
        for (const side2 of [az, bz]) posts(ax, bx, (at, width, y0, y1, block) => fill(at, y0, side2, at + width, y1, side2, block));
        for (const side2 of [ax, bx]) posts(az, bz, (at, width, y0, y1, block) => fill(side2, y0, at, side2, y1, at + width, block));
        for (let step = 0; step <= 4; step += 1) fill(ax - 1 + step, top + 1 + step, az - 1 + step, bx + 1 - step, top + 1 + step, bz + 1 - step, floor);
      };
      house(1, 4, 57, 61, 2);
      house(9, 4, 49, 36, 3);
      house(28, 0, 40, 8, 1);
      fill(32, 1, 0, 36, 4, 4, '');
    },
  };
};

const fortress: Maker = ({ random }, _ground, chunkX, chunkZ) => {
  const rooms = fortressRooms(random, chunkX, chunkZ);
  return {
    boxes: rooms.map(({ box }) => box),
    build(grid) {
      const [brick, fence] = ['nether_bricks', 'nether_brick_fence'];
      for (const { kind, box, side } of rooms) {
        const pen = new Pen(grid, box, side);
        const [width, length] = side === 'north' || side === 'south' ? [box[3] - box[0], box[5] - box[2]] : [box[5] - box[2], box[3] - box[0]];
        const height = box[4] - box[1];
        const deck = (x0: number, z0: number, x1: number, z1: number) => {
          pen.fill(x0, 3, z0, x1, 4, z1, brick);
          pen.fill(x0, 5, z0, x1, 5, z1, brick);
          pen.fill(x0 + (x1 - x0 > 4 && z1 - z0 <= 4 ? 0 : 1), 5, z0 + (z1 - z0 > 4 && x1 - x0 <= 4 ? 0 : 1), x1 - (x1 - x0 > 4 && z1 - z0 <= 4 ? 0 : 1), 5, z1 - (z1 - z0 > 4 && x1 - x0 <= 4 ? 0 : 1), '');
        };
        const pier = (x0: number, z0: number, x1: number, z1: number) => pen.fill(x0, Math.min(0, 28 - box[1]), z0, x1, 2, z1, brick);
        if (kind === 'bridge') {
          deck(0, 0, width, length);
          pier(0, 0, width, 1);
          pier(0, length - 1, width, length);
        } else if (kind === 'end') deck(0, 0, width, 3);
        else if (kind === 'bridgeCrossing') {
          deck(7, 0, 11, length);
          deck(0, 7, width, 11);
          pen.fill(8, 5, 1, 10, 5, length, '');
          pen.fill(1, 5, 8, width - 1, 5, 10, '');
          pen.fill(8, 5, 0, 10, 5, 0, '');
          pen.fill(0, 5, 8, width, 5, 10, '');
          pier(7, 7, 11, 11);
        } else if (kind === 'stairs' || kind === 'crossing' || kind === 'throne') {
          const top = kind === 'throne' ? 5 : height;
          pen.fill(0, 0, 0, width, 1, length, brick);
          pen.fill(0, 2, 0, width, top, length, brick);
          pen.fill(1, 2, 1, width - 1, top, length - 1, '');
          for (const at of [0, width]) pen.fill(at, 4, 2, at, 5, length - 2, fence);
          if (kind === 'throne') pen.fill(3, 2, 5, 3, 2, 5, 'spawner');
        } else if (kind === 'entrance' || kind === 'garden') {
          pen.fill(0, 3, 0, width, 4, length, brick);
          pen.fill(0, 5, 0, width, height - 1, length, brick);
          pen.fill(1, 5, 1, width - 1, height - 1, length - 1, '');
          for (let at = 0; at <= width; at += 2) {
            for (const other of [0, length]) pen.fill(at, height, other, at, height, other, brick);
            for (const other of [0, width]) pen.fill(other, height, at, other, height, at, brick);
          }
          for (const at of [3, 9]) {
            for (const other of [0, length]) pen.fill(at, 7, other, at, 9, other, fence);
            for (const other of [0, width]) pen.fill(other, 7, at, other, 9, at, fence);
          }
          pier(4, 0, 8, length);
          if (kind === 'garden') for (const x of [3, 8]) pen.fill(x, 5, 8, x + 1, 5, 10, 'soul_sand');
          else pen.fill(6, 5, 6, 6, 5, 6, 'lava');
        } else if (kind === 'corridorStairs') {
          for (let z = 0; z <= length; z += 1) {
            const floor = Math.max(1, 7 - z);
            pen.fill(0, floor - 1, z, width, floor, z, brick);
            for (const at of [0, width]) pen.fill(at, floor + 1, z, at, floor + 6, z, brick);
            pen.fill(1, floor + 1, z, width - 1, floor + 5, z, '');
            pen.fill(0, floor + 6, z, width, floor + 6, z, brick);
          }
        } else {
          pen.fill(0, 0, 0, width, height - 1, length, brick);
          pen.fill(1, 2, 1, width - 1, height - 2, length - 1, '');
          for (const at of [0, width]) pen.fill(at, 3, 2, at, 4, 2, fence);
        }
      }
      doors(grid, rooms, 2);
    },
  };
};

/** Opens the walls between rooms. */
function doors(grid: Grid, rooms: Room[], up: number) {
  for (const { entrance: [x, y, z], side, kind } of rooms) {
    if (kind === 'start') continue;
    const back = side === 'north' ? 1 : side === 'south' ? -1 : 0;
    const aside = side === 'west' ? 1 : side === 'east' ? -1 : 0;
    for (let i = 0; i < 3; i += 1) {
      for (let dy = up; dy < up + 3; dy += 1) {
        for (const n of [0, 1]) {
          const [dx, dz] = back === 0 ? [aside * n, i] : [i, back * n];
          grid.set(x + dx, y + dy, z + dz, 0);
        }
      }
    }
  }
}

function randomFor(seed: bigint, chunkX: number, chunkZ: number): JavaRandom {
  const random = new JavaRandom().seedWith(seed);
  const [a, b] = [random.nextLong(), random.nextLong()];
  return new JavaRandom().seedWith(BigInt.asIntN(64, (BigInt(chunkX) * a) ^ (BigInt(chunkZ) * b) ^ seed));
}

const stronghold: Maker = (_start, { config, seed }, chunkX, chunkZ) => {
  const rooms = strongholdRooms(attempt => randomFor(BigInt.asIntN(64, seed + BigInt(attempt)), chunkX, chunkZ), chunkX, chunkZ, config.seaLevel, config.minY);
  return {
    boxes: rooms.map(({ box }) => box),
    build(grid) {
      const brick = 'stone_bricks';
      for (const { kind, box, side } of rooms) {
        const pen = new Pen(grid, box, side);
        const [width, length] = side === 'north' || side === 'south' ? [box[3] - box[0], box[5] - box[2]] : [box[5] - box[2], box[3] - box[0]];
        const height = box[4] - box[1];
        if (kind === 'straightStairs') {
          for (let z = 0; z <= length; z += 1) {
            const floor = Math.max(0, Math.min(6, 7 - z));
            pen.fill(0, floor, z, width, floor + 4, z, brick);
            pen.fill(1, floor + 1, z, width - 1, floor + 3, z, z === length ? brick : '');
          }
          continue;
        }
        pen.room(0, 0, 0, width, height, length, brick);
        if (kind === 'library') {
          for (let z = 2; z < length - 1; z += 2) for (const x of [2, width - 4]) pen.fill(x, 1, z, x + 2, 3, z, 'bookshelf');
          if (height > 6) {
            pen.fill(1, 5, 1, 3, 5, length - 1, 'oak_planks');
            pen.fill(width - 3, 5, 1, width - 1, 5, length - 1, 'oak_planks');
          }
        } else if (kind === 'portal') {
          pen.fill(3, 1, 8, 7, 2, 12, brick);
          pen.fill(3, 3, 8, 7, 3, 12, 'end_portal_frame');
          pen.fill(4, 3, 9, 6, 3, 11, '');
          pen.fill(3, 3, 8, 3, 3, 8, '');
          pen.fill(7, 3, 8, 7, 3, 8, '');
          pen.fill(3, 3, 12, 3, 3, 12, '');
          pen.fill(7, 3, 12, 7, 3, 12, '');
          pen.fill(4, 2, 9, 6, 2, 11, 'lava');
        } else if (kind === 'prison') pen.fill(4, 1, 1, 4, 3, length - 1, 'iron_bars[north=true,south=true]');
        else if (kind === 'crossing') pen.fill(5, 1, 5, 5, 3, 5, brick);
        else if (kind === 'chest') pen.fill(3, 1, 3, 3, 1, 3, 'chest');
        else if (kind === 'stairs' || kind === 'start') {
          for (let step = 0; step < 7; step += 1) {
            const [x, z] = [[1, 1], [1, 2], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1]][step];
            pen.fill(x, 1, z, x, 7 - step, z, brick);
          }
        }
      }
      doors(grid, rooms, 0);
    },
  };
};

const mineshaft: Maker = ({ first, json }, ground) => {
  const boxes = first!.boxes!;
  const isMesa = json.mineshaft_type === 'mesa';
  return {
    boxes,
    build(grid) {
      const wood = isMesa ? 'dark_oak' : 'oak';
      for (const [index, box] of boxes.entries()) {
        const [x0, y0, z0, x1, y1, z1] = box;
        const pen = new Pen(grid, box, 'south');
        const [w, h, d] = [x1 - x0, y1 - y0, z1 - z0];
        if (index === 0) {
          pen.fill(0, 0, 0, w, 0, d, 'dirt');
          continue;
        }
        if (w === 4 && d === 4) {
          pen.fill(1, -1, 0, 3, -1, 4, `${wood}_planks`);
          pen.fill(0, -1, 1, 4, -1, 3, `${wood}_planks`);
          for (const x of [1, 3]) for (const z of [1, 3]) pen.fill(x, 0, z, x, h, z, `${wood}_planks`);
          continue;
        }
        const isAlongZ = d > w;
        const length = isAlongZ ? d : w;
        if (h > 2) {
          // Which way these stairs go does not matter from afar.
          continue;
        }
        const put = (aside0: number, y: number, at0: number, aside1: number, top: number, at1: number, block: string) =>
          (isAlongZ ? pen.fill(aside0, y, at0, aside1, top, at1, block) : pen.fill(at0, y, aside0, at1, top, aside1, block));
        put(0, -1, 0, 2, -1, length, `${wood}_planks`);
        put(1, 0, 0, 1, 0, length, `rail[shape=${isAlongZ ? 'north_south' : 'east_west'}]`);
        for (let at = 2; at <= length; at += 5) {
          put(0, 0, at, 0, 1, at, `${wood}_fence`);
          put(2, 0, at, 2, 1, at, `${wood}_fence`);
          put(0, 2, at, 2, 2, at, `${wood}_planks`);
        }
      }
      // Minecraft builds nothing of it in the open.
      grid.forEach((x, y, z) => {
        if (y >= ground.roughHeightAt(x, z, false) - 2) grid.set(x, y, z, 0);
      });
    },
  };
};

/** Stands for a structure whose looks are not known, as in a version or a mod to come. */
export function buildStandIn(grid: Grid, [x, y, z]: Position) {
  const pen = new Pen(grid, [x - 4, y, z - 4, x + 4, y + 9, z + 4], 'south');
  pen.fill(0, -4, 0, 8, 0, 8, 'cobblestone');
  pen.room(1, 0, 1, 7, 5, 7, 'oak_planks');
  for (const cx of [1, 7]) for (const cz of [1, 7]) pen.fill(cx, 1, cz, cx, 5, cz, 'oak_log');
  pen.fill(4, 1, 1, 4, 2, 1, '');
  for (const cx of [1, 7]) pen.fill(cx, 2, 3, cx, 3, 5, 'glass');
  for (let i = 0; i < 5; i += 1) pen.fill(i, 5 + i, 0, 8 - i, 5 + i, 8, 'dark_oak_planks');
}

const MAKERS: Record<string, Maker> = {
  desert_pyramid: desertPyramid,
  jungle_temple: jungleTemple,
  swamp_hut: swampHut,
  ocean_monument: monument,
  buried_treasure: buriedTreasure,
  woodland_mansion: mansion,
  fortress,
  stronghold,
  mineshaft,
};

export const hasModel = (type: string) => type in MAKERS;

export const makeModel = (start: StructureStart, ground: Ground, chunkX: number, chunkZ: number): Built =>
  MAKERS[start.type](start, ground, chunkX, chunkZ);
