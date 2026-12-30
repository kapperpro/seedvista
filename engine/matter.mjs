/** Tells what blocks are made of, by their names, as saved worlds say nothing else about them. */

export const AIR = 0;
export const FLUID = 1;
export const SOLID = 2;

const FLUIDS = /^(water|lava|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;

/** Blocks that would be far too large if they were shown as whole ones: plants, and small things. */
const SMALL = new RegExp(`^(${[
  '(cave_|void_)?air', 'light', 'structure_void', 'barrier', 'moving_piston',
  'snow', '(soul_)?fire', '(nether|end)_portal', 'end_gateway', 'cobweb', 'tripwire', 'tripwire_hook', 'redstone_wire', 'lever', 'ladder', 'chain', '\\w+_chain', 'end_rod',
  '\\w*(torch|lantern|candle|button|pressure_plate|sign|banner|rail|head|skull|carpet|lightning_rod|_bud|_cluster|_bars)', 'repeater', 'comparator',
  '\\w*sapling', '\\w*propagule', '(short_|tall_)?(dry_)?grass', '(large_)?fern', '(dead_|firefly_|sweet_berry_)?bush', 'leaf_litter', 'wildflowers', 'pink_petals',
  '\\w*(dandelion|tulip|orchid|eyeblossom)', 'poppy', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'lily_pad', 'wither_rose', 'torchflower', 'sunflower', 'lilac',
  'rose_bush', 'peony', 'pitcher_plant', 'cactus_flower', 'spore_blossom', '(brown|red)_mushroom', '(crimson|warped)_(fungus|roots)', 'nether_sprouts', 'nether_wart',
  'wheat', 'carrots', 'potatoes', 'beetroots', 'cocoa', '\\w+_crop', '(attached_)?(melon|pumpkin)_stem', 'sugar_cane', 'bamboo', 'bamboo_sapling',
  'vine', '\\w+_vines?(_plant)?', 'glow_lichen', 'sculk_vein', 'hanging_roots', 'pale_hanging_moss', 'resin_clump', 'small_dripleaf', 'big_dripleaf_stem', 'pointed_dripstone',
  '(dead_)?(tube|brain|bubble|fire|horn)_coral(_fan|_wall_fan)?', 'sea_pickle', 'frogspawn', 'turtle_egg', 'flower_pot', 'potted_\\w+',
].join('|')})$`);

/** Things standing in water say so with a property, which is up to the caller. */
export function matterOf(id) {
  const name = id.slice(id.indexOf(':') + 1);
  if (FLUIDS.test(name)) return FLUID;
  if (!SMALL.test(name)) return SOLID;
  return AIR;
}
