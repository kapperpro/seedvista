/**
 * Small pictures for structures. Those in the folder "structure-icons" come first, then those made of Minecraft's
 * textures. The others are drawn here, also until the textures have arrived.
 */
import type { MinecraftIcon } from './minecraftIcons.ts';

/** Pixels a side of a picture, and of a whole icon with its frame. */
const GLYPH = 9;
const GRID = GLYPH + 2;

/** Part of a structure's name, its color, its picture, and what stands for it in Minecraft. The first that fits is used. */
const ICONS: [name: RegExp, color: string, picture: string, minecraft?: MinecraftIcon][] = [
  [/abandoned_camp/, '#6b7a3a', '......... ....#.... ...###... ...#.#... ..##.##.. ..#...#.. .##...##. .#.....#. #########', 'campfire'],
  [/village/, '#b4692e', '....#.... ...###... ..#####.. .#######. ######### .#######. .##...##. .##...##. .##...##.', 'villager'],
  [/outpost/, '#5b6470', '#.#.#.#.. #######.. .#####... ..###.... ..###.... ..#.#.... ..###.... ..###.... .#####...', 'pillager'],
  [/mansion/, '#5a3a22', '..#...#.. .###.###. ######### #.#.#.#.# ######### #.#.#.#.# ######### ####.#### ####.####', 'totem'],
  [/monument/, '#2b8c86', '....#.... ...###... ..#.#.#.. .#######. .#.#.#.#. ######### #.#.#.#.# #.#.#.#.# #########', 'guardian'],
  [/ancient_city/, '#0e4a5c', '######### #.......# #.#####.# #.#...#.# #.#...#.# #.#...#.# #.#####.# #.......# ##.....##', 'soul_lantern'],
  [/stronghold/, '#3f7d4e', '......... ..#####.. .#.....#. #..###..# #.#####.# #..###..# .#.....#. ..#####.. .........', 'ender_eye'],
  [/trial/, '#b5653a', '##..#..## ##..#..## ....#.... ..#####.. ###...### ..#####.. ....#.... ##..#..## ##..#..##', 'trial_spawner'],
  [/trail_ruin/, '#8f5a48', '......... ..#...... ..#...#.. .##..##.. .##..###. ###..###. ###.####. ######### .........', 'brush'],
  [/jungle/, '#4b7a2b', '...###... ...#.#... ..#####.. ..##.##.. .###.###. .###.###. ####.#### ####.#### #########', 'mossy_cobblestone'],
  [/desert_pyramid|pyramid$/, '#c29a35', '......... ....#.... ...###... ...###... ..##.##.. .###.###. .###.###. ######### .........', 'sandstone'],
  [/igloo/, '#5a9cc4', '......... ......... ...###... ..#####.. .#.###.#. ######### ###...### ###...### ###...###', 'snowball'],
  [/hut|witch/, '#5b4a72', '....#.... ...###... ...###... ..#####.. ######### ..#.#.#.. ..#####.. ..#...#.. ..#...#..', 'witch'],
  [/shipwreck|ship/, '#7a5230', '....#.... ....##... ....###.. ....####. ....#.... ######### .#######. ..#####.. .........', 'boat'],
  [/ruined_portal|portal/, '#7b35b0', '.######.. .#....#.. .#.##.... .#.##..#. .#.##..#. .#.##..#. .#.##..#. .#.....#. .#######.', 'portal'],
  [/treasure/, '#a83232', '......... ##.....## .##...##. ..##.##.. ...###... ..##.##.. .##...##. ##.....## .........', 'chest'],
  [/mineshaft|mine/, '#6e6257', '..#####.. .##...##. ##.....## #.....### .....##.# ....##... ...##.... ..##..... .##......', 'rail'],
  [/ocean_ruin/, '#3a74a8', '......... .##...##. .##...##. .##...... .##...##. .##...##. .##.#.##. ######### .........', 'nautilus_shell'],
  [/fortress/, '#7a1f25', '#.#...#.# ###...### ######### ######### ##.###.## ##.###.## ##.###.## ##.###.## ##.###.##', 'blaze'],
  [/bastion/, '#39343f', '......... ##..#..## ######### #.#...#.# ######### ##.....## ##.###.## ##.###.## #########', 'piglin'],
  [/fossil/, '#8a7f6a', '......... .#.....#. ##.....## .#######. ..#.#.#.. .#######. ##.....## .#.....#. .........', 'bone'],
  [/end_city|city/, '#a77fb0', '..#####.. ..#.#.#.. ..#####.. ...###... .#######. .#.#.#.#. .#######. ...###... ...###...', 'shulker'],
  [/dungeon|crypt|catacomb|tomb/, '#55555f', '..#####.. .#######. .#..#..#. .#..#..#. .#######. ..##.##.. ..#####.. ..#.#.#.. .........', 'spawner'],
  [/tower|castle|keep|fort/, '#66707d', '.#.#.#.#. .#######. .#######. ..#####.. ..##.##.. ..#####.. ..##.##.. ..##.##.. .#######.'],
  [/house|cabin|cottage|camp|tavern|inn$|farm/, '#8a6a3c', '....#.... ...###... ..#####.. .#######. ######### .#######. .##...##. .##...##. .##...##.'],
];

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('_');

/** Own pictures by the structure they are for, the most exact name first. */
const own = (await Promise.all(
  Object.entries(import.meta.glob<string>('/structure-icons/*.{png,webp}', { eager: true, query: '?url', import: 'default' })).map(async ([file, url]) => {
    const name = words(file.slice(file.lastIndexOf('/') + 1, file.lastIndexOf('.')));
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      return { name, image };
    } catch {
      console.warn(`The picture ${file} cannot be read.`);
      return null;
    }
  }),
)).filter(icon => icon !== null).sort((a, b) => b.name.length - a.name.length);

/** The picture as large as it fits, with sharp pixels if it is small. */
function drawPicture(context: CanvasRenderingContext2D, image: HTMLImageElement | HTMLCanvasElement, size: number) {
  const factor = size / Math.max(image.width, image.height);
  const [width, height] = [image.width * factor, image.height * factor];
  context.imageSmoothingEnabled = factor < 1;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
}

/** Everything else gets a color of its own and its first letter. */
function hue(text: string): number {
  let hash = 7;
  for (const letter of text) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return hash % 360;
}

const canvases = new Map<string, HTMLCanvasElement>();
let minecraft: ReadonlyMap<MinecraftIcon, HTMLCanvasElement> = new Map();
const listeners = new Set<() => void>();

/** From now on, icons are made of these where there is one. */
export function setMinecraftIcons(icons: ReadonlyMap<MinecraftIcon, HTMLCanvasElement>) {
  minecraft = icons;
  canvases.clear();
  for (const listener of listeners) listener();
}

/** Calls back when icons look different from before. Returns how to stop that. */
export function onIconsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Is another one whenever icons look different from before. */
export const currentIcons = () => minecraft;

/** An icon whose pixels are `scale` pixels large. */
export function structureIcon(id: string, scale: number): HTMLCanvasElement {
  const path = id.slice(id.indexOf(':') + 1);
  const icon = ICONS.findIndex(([name]) => name.test(path));
  const name = `_${words(path)}_`;
  const picture = own.find(({ name: part }) => part && name.includes(`_${part}_`));
  const key = `${picture ? `own ${picture.name}` : icon < 0 ? path : icon} ${scale}`;
  let canvas = canvases.get(key);
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = GRID * scale;
  const context = canvas.getContext('2d')!;
  canvases.set(key, canvas);
  const image = picture?.image ?? minecraft.get(ICONS[icon]?.[3]!);
  if (image) {
    drawPicture(context, image, canvas.width);
    return canvas;
  }
  context.scale(scale, scale);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, GRID, GRID);
  context.fillStyle = icon < 0 ? `hsl(${hue(path)} 55% 38%)` : ICONS[icon][1];
  context.fillRect(0.5, 0.5, GRID - 1, GRID - 1);
  context.fillStyle = '#ffffff';
  if (icon < 0) {
    context.font = 'bold 8px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(path.replace(/^.*\//, '')[0]?.toUpperCase() ?? '?', GRID / 2, GRID / 2 + 0.5);
  } else {
    ICONS[icon][2].split(' ').forEach((row, y) => [...row].forEach((cell, x) => {
      if (cell === '#') context.fillRect(x + 1, y + 1, 1, 1);
    }));
  }
  return canvas;
}
