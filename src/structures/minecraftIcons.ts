/**
 * Icons put together from Minecraft's own textures: items, blocks and the faces of its creatures. They are read from
 * Mojang's file while the program runs, so none of them are part of this project.
 */
import type { Assets } from '../assets/assets.ts';

/** A rectangle of a texture and where it goes, in pixels of Minecraft's own textures. Packs may have finer ones. */
interface Part {
  /** Below "textures", without ".png". Of several names the first that exists is used, as versions differ. */
  files: string[];
  from: [x: number, y: number, width: number, height: number];
  to: [x: number, y: number];
  /** Chests are stored upside down. */
  isFlipped?: boolean;
}

interface Recipe {
  width: number;
  height: number;
  parts: Part[];
  /** Seen through holes, instead of the white border. */
  backdrop?: string;
}

/** Items and blocks are a picture already. Of animated ones this is the first frame. */
const single = (file: string, times = 1): Recipe => ({
  width: 16,
  height: 16,
  parts: Array.from({ length: times }, () => ({ files: [file], from: [0, 0, 16, 16], to: [0, 0] })),
});

/** The fronts of the boxes a creature consists of, from back to front. */
const creature = (files: string[], width: number, height: number, ...boxes: [...Part['from'], ...Part['to']][]): Recipe => ({
  width,
  height,
  parts: boxes.map(([x, y, w, h, toX, toY]) => ({ files, from: [x, y, w, h], to: [toX, toY] })),
});

const CHEST = ['entity/chest/normal'];

const RECIPES = {
  villager: creature(['entity/villager/villager'], 8, 11, [8, 8, 8, 10, 0, 0], [26, 2, 2, 4, 3, 7]),
  pillager: creature(['entity/illager/pillager'], 8, 11, [8, 8, 8, 10, 0, 0], [26, 2, 2, 4, 3, 7]),
  witch: creature(['entity/witch/witch', 'entity/witch'], 10, 19,
    [8, 8, 8, 10, 1, 8], [26, 2, 2, 4, 4, 15], [1, 1, 1, 1, 5, 17], [10, 74, 10, 2, 0, 8], [7, 83, 7, 4, 2, 4], [4, 91, 4, 4, 4, 0]),
  piglin: creature(['entity/piglin/piglin'], 12, 8,
    [43, 10, 1, 5, 0, 2], [55, 10, 1, 5, 11, 2], [8, 8, 10, 8, 1, 0], [32, 2, 4, 4, 4, 4], [3, 1, 1, 2, 3, 6], [3, 5, 1, 2, 8, 6]),
  blaze: creature(['entity/blaze/blaze', 'entity/blaze'], 8, 8, [8, 8, 8, 8, 0, 0]),
  guardian: creature(['entity/guardian/guardian', 'entity/guardian'], 16, 16,
    [12, 40, 2, 12, 0, 2], [12, 40, 2, 12, 14, 2], [28, 52, 12, 2, 2, 0], [28, 52, 12, 2, 2, 14], [16, 16, 12, 12, 2, 2], [9, 1, 2, 2, 7, 7]),
  shulker: creature(['entity/shulker/shulker'], 16, 19, [6, 58, 6, 6, 5, 9], [16, 44, 16, 8, 0, 11], [16, 16, 16, 12, 0, 0]),
  chest: {
    width: 14,
    height: 14,
    parts: [
      { files: CHEST, from: [42, 33, 14, 10], to: [0, 4], isFlipped: true },
      { files: CHEST, from: [42, 14, 14, 5], to: [0, 0], isFlipped: true },
      { files: CHEST, from: [4, 1, 2, 4], to: [6, 3], isFlipped: true },
    ],
  },
  boat: single('item/oak_boat'),
  bone: single('item/bone'),
  brush: single('item/brush'),
  campfire: single('item/campfire'),
  ender_eye: single('item/ender_eye'),
  mossy_cobblestone: single('block/mossy_cobblestone'),
  nautilus_shell: single('item/nautilus_shell'),
  // It is translucent, and would let the white border shine through.
  portal: single('block/nether_portal', 4),
  rail: single('block/rail'),
  sandstone: single('block/chiseled_sandstone'),
  snowball: single('item/snowball'),
  soul_lantern: single('item/soul_lantern'),
  spawner: { ...single('block/spawner'), backdrop: '#0d141b' },
  totem: single('item/totem_of_undying'),
  trial_spawner: { ...single('block/trial_spawner_side_active'), backdrop: '#0d141b' },
} satisfies Record<string, Recipe>;

export type MinecraftIcon = keyof typeof RECIPES;

/** Pixels of the longer side, and of the white border around it. */
const SIZE = 128;
const BORDER = 8;

function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingEnabled = false;
  return [canvas, context];
}

/** Null if a texture is missing. */
async function draw({ width, height, parts, backdrop }: Recipe, texture: (file: string) => Promise<HTMLCanvasElement | null>): Promise<HTMLCanvasElement | null> {
  const scale = Math.floor(SIZE / Math.max(width, height));
  const [picture, context] = newCanvas(width * scale, height * scale);
  if (backdrop) {
    context.fillStyle = backdrop;
    context.fillRect(0, 0, picture.width, picture.height);
  }
  for (const { files, from: [x, y, w, h], to, isFlipped } of parts) {
    let image: HTMLCanvasElement | null = null;
    for (const file of files) image ??= await texture(file);
    if (!image) return null;
    const detail = image.width / (files[0].startsWith('entity/') ? 64 : 16);
    context.save();
    context.translate(to[0] * scale, (to[1] + (isFlipped ? h : 0)) * scale);
    if (isFlipped) context.scale(1, -1);
    context.drawImage(image, x * detail, y * detail, w * detail, h * detail, 0, 0, w * scale, h * scale);
    context.restore();
  }

  const [shape, shapeContext] = newCanvas(picture.width, picture.height);
  shapeContext.drawImage(picture, 0, 0);
  shapeContext.globalCompositeOperation = 'source-in';
  shapeContext.fillStyle = '#ffffff';
  shapeContext.fillRect(0, 0, shape.width, shape.height);

  const [icon, iconContext] = newCanvas(SIZE + 2 * BORDER, SIZE + 2 * BORDER);
  const left = Math.floor((icon.width - picture.width) / 2);
  const top = Math.floor((icon.height - picture.height) / 2);
  for (let dy = -BORDER; dy <= BORDER; dy += BORDER / 2) {
    for (let dx = -BORDER; dx <= BORDER; dx += BORDER / 2) iconContext.drawImage(shape, left + dx, top + dy);
  }
  iconContext.drawImage(picture, left, top);
  return icon;
}

/** Those whose textures cannot be had are left out. */
export async function loadMinecraftIcons(assets: Assets): Promise<Map<MinecraftIcon, HTMLCanvasElement>> {
  const textures = new Map<string, Promise<HTMLCanvasElement | null>>();
  const texture = (file: string) => {
    let image = textures.get(file);
    if (!image) {
      image = assets.image(`assets/minecraft/textures/${file}.png`).then(data => {
        if (!data) return null;
        const [canvas, context] = newCanvas(data.width, data.height);
        context.putImageData(data, 0, 0);
        return canvas;
      });
      textures.set(file, image);
    }
    return image;
  };
  const icons = await Promise.all(Object.entries(RECIPES).map(async ([name, recipe]) => [name as MinecraftIcon, await draw(recipe, texture)] as const));
  return new Map(icons.filter((icon): icon is [MinecraftIcon, HTMLCanvasElement] => icon[1] !== null));
}
