import { hash } from './hash.ts';
import type { Forest, TreeKind } from './types.ts';

/** A box of a tree model, in blocks relative to the block the tree stands on. */
export type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

function canopy({ shape, radius: r }: TreeKind, h: number): Box[] {
  switch (shape) {
    case 'conifer': return [
      [-2, 2, -2, 3, 4, 3],
      [-1, 4, -1, 2, 5, 2],
      [-2, 5, -2, 3, 6, 3],
      [-1, 6, -1, 2, Math.max(h, 7), 2],
      [0, Math.max(h, 7), 0, 1, Math.max(h, 7) + 2, 1],
    ];
    case 'giantConifer': return [
      [-2, h - 10, -2, 4, h - 7, 4],
      [-1, h - 7, -1, 3, h - 5, 3],
      [-2, h - 5, -2, 4, h - 3, 4],
      [-1, h - 3, -1, 3, h + 1, 3],
    ];
    case 'umbrella': return [
      [-r, h, -r, r + 1, h + 1, r + 1],
      [-r + 1, h + 1, -r + 1, r, h + 2, r],
    ];
    case 'dark': return [
      [-2, h - 1, -2, 4, h + 1, 4],
      [-1, h + 1, -1, 3, h + 2, 3],
    ];
    case 'cherry': return [
      [-3, h - 1, -3, 4, h + 1, 4],
      [-2, h + 1, -2, 3, h + 3, 3],
    ];
    default: return [
      [-r, Math.max(0, h - 2), -r, r + 1, h, r + 1],
      [-r + 1, h, -r + 1, r, h + 2, r],
    ];
  }
}

export interface Tree {
  x: number;
  z: number;
  kind: TreeKind;
  height: number;
}

/** At most one tree grows in each square of this many blocks, so 16 per chunk. */
export const TREE_CELL = 4;

export interface TreeSpot {
  x: number;
  z: number;
  roll: number;
}

/**
 * Places trees by biome. Minecraft's own tree placement depends on every block placed before it, so positions here
 * are only plausible: the kinds and density fit the biome, single trees do not match the game.
 */
export class TreePlanter {
  private readonly salt: number;

  constructor(seed: bigint) {
    this.salt = Number(BigInt.asIntN(31, seed));
  }

  /** Where a tree would grow in a square of TREE_CELL blocks, whatever the biome. */
  spot(cellX: number, cellZ: number): TreeSpot {
    return {
      x: cellX * TREE_CELL + Math.floor(hash(cellX, cellZ, this.salt + 1) * TREE_CELL),
      z: cellZ * TREE_CELL + Math.floor(hash(cellX, cellZ, this.salt + 2) * TREE_CELL),
      roll: hash(cellX, cellZ, this.salt),
    };
  }

  treeFor(forest: Forest, { x, z, roll }: TreeSpot): Tree | null {
    if (forest.kinds.length === 0 || roll >= forest.perChunk / 16) return null;
    const kind = this.kind(forest, x, z);
    const span = kind.maxHeight - kind.minHeight + 1;
    return { x, z, kind, height: kind.minHeight + Math.floor(hash(x, z, this.salt + 3) * span) };
  }

  /** The kind of tree covering a wide column seen from afar, or null where the ground shows. */
  canopyAt(forest: Forest, x: number, z: number): TreeKind | null {
    const coverage = Math.min(0.95, forest.perChunk * 0.08);
    return forest.kinds.length > 0 && hash(x, z, this.salt + 4) < coverage ? this.kind(forest, x, z) : null;
  }

  private kind({ kinds }: Forest, x: number, z: number): TreeKind {
    let roll = hash(x, z, this.salt + 5) * kinds.reduce((sum, kind) => sum + kind.weight, 0);
    return kinds.find(kind => (roll -= kind.weight) < 0) ?? kinds[0];
  }
}

export function treeBoxes({ kind, height }: Tree): { box: Box; block: string }[] {
  return [
    { box: [0, 0, 0, kind.trunkWidth, height, kind.trunkWidth], block: kind.log },
    ...canopy(kind, height).map(box => ({ box, block: kind.leaves })),
  ];
}
