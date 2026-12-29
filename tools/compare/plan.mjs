/** What is compared with Minecraft: worlds, seeds, and squares of 256 blocks in them. */
import os from 'node:os';
import path from 'node:path';

/** Everything the comparison makes goes here, and nowhere else. */
export const WORK = process.env.SEEDVISTA_TEST ?? path.join(os.homedir(), 'Documents', 'seedvista-test');
export const SEEDS = ['12345', '98765', '-4172144997902289642'];
/** Blocks per side of a square, which is as much as one command can keep loaded. */
export const SIDE = 256;

const OVERWORLD = [[0, 0], [-2048, 1024], [5120, -3072], [-9984, 8192]];
const NETHER = [[0, 0], [1024, -2048]];
const END = [[0, 0], [2048, 1024]];
/** For the seed 12345: pale gardens, which are dark forests in 1.21.1. */
const PALE = { 'minecraft:overworld': [[-2048, -2624], [-3840, 2048], [128, -640]] };
/** For the seed 12345: dappled forests and, below ground, ice caves, which are new in 26.3 and 26.4.1. */
const NEW_BIOMES = { 'minecraft:overworld': [[512, -896], [640, 512]] };
const ALL = { 'minecraft:overworld': OVERWORLD, 'minecraft:the_nether': NETHER, 'minecraft:the_end': END };

/** `pack`: the file name of a datapack in WORK/packs. */
export const SETS = {
  'vanilla-1.21.1': { version: '1.21.1', pack: null, places: ALL },
  'vanilla-26.2': { version: '26.2', pack: null, places: ALL },
  'vanilla-26.3': { version: '26.3', pack: null, places: ALL },
  'vanilla-26.4.1': { version: '26.4.1', pack: null, places: ALL },
  'jjthunder-1.21.1': { version: '1.21.1', pack: 'JJThunder_To_The_Max_1.21.0_1.21.1_v0.6.0.zip', places: { 'minecraft:overworld': OVERWORLD } },
  // Shows how much of the difference comes from aquifers, which the program does not know.
  'noaquifers-1.21.1': { version: '1.21.1', pack: null, noAquifers: true, places: { 'minecraft:overworld': OVERWORLD } },
  'palegarden-1.21.1': { version: '1.21.1', pack: null, places: PALE },
  'palegarden-26.2': { version: '26.2', pack: null, places: PALE },
  'newbiomes-26.3': { version: '26.3', pack: null, places: NEW_BIOMES },
  'newbiomes-26.4.1': { version: '26.4.1', pack: null, places: NEW_BIOMES },
};

export const worldName = (set, seed) => `${set}_${seed}`;
export const placeName = (dimension, [x, z]) => `${dimension.slice(10)}_${x}_${z}`;

/**
 * Worlds whose structures are compared. Minecraft plans structures up to about 11 chunks around finished ones, so these
 * are single chunks, `spacing` apart, with `side` of them a side around the chunk `at`.
 * With this many rare biomes, single searches take Minecraft minutes, so small worlds go without them.
 */
export const STRUCTURE_SETS = {
  'structures-1.21.1': { version: '1.21.1', pack: null },
  'structures-26.2': { version: '26.2', pack: null },
  'structures-26.3': { version: '26.3', pack: null },
  'structures-26.4.1': { version: '26.4.1', pack: null },
  'structures-jjthunder-1.21.1': { version: '1.21.1', pack: 'JJThunder_To_The_Max_1.21.0_1.21.1_v0.6.0.zip', isSmall: true },
  // See structure-pack.mjs.
  'structures-made-up-1.21.1': { version: '1.21.1', pack: 'structures-test-1.21.1.zip', isSmall: true },
  'structures-made-up-dry-1.21.1': { version: '1.21.1', pack: 'structures-test-1.21.1.zip', isSmall: true, noAquifers: true },
  'structures-made-up-dry-26.2': { version: '26.2', pack: 'structures-test-26.2.zip', isSmall: true, noAquifers: true },
};
export const STRUCTURE_GRIDS = {
  'minecraft:overworld': [{ at: [0, 0], side: 7, spacing: 22 }, { at: [-600, 500], side: 4, spacing: 22 }],
  'minecraft:the_nether': [{ at: [0, 0], side: 5, spacing: 22 }],
  'minecraft:the_end': [{ at: [150, 120], side: 5, spacing: 22 }],
};
/** Enough for worlds that are full of structures or slow. */
export const SMALL_GRIDS = { 'minecraft:overworld': [{ at: [0, 0], side: 4, spacing: 22 }] };
/** From where Minecraft searches for the nearest structure of each kind. */
export const ORIGINS = [[0, 0], [12000, -7000], [-30000, 25000], [250000, 180000]];
