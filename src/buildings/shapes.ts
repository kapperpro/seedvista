/** Finds out what blocks look like, from the models of Minecraft and of packs. */
import type { TextureLayer } from '../assets/blocks.ts';
import { splitId } from '../assets/assets.ts';
import { asObject, type Json, type JsonObject, type Rgb } from '../worldgen/types.ts';
import { stateKey, type BlockState } from './blockState.ts';

type Triple = [number, number, number];

/** What colors a face, if its texture asks for it. */
export type Paint = 'none' | 'grass' | 'foliage' | 'water';

export interface Face {
  layer: number;
  paint: Paint;
  /** Average color in sRGB, before painting. */
  color: Rgb;
}

/** A box within a block, in sixteenths. */
export interface Part {
  from: Triple;
  to: Triple;
  /** In the order of QuadBuffer: up, down, west, east, north and south. */
  faces: (Face | null)[];
}

export interface Shape {
  parts: Part[];
  /** Whether nothing behind it can be seen. */
  isOpaque: boolean;
}

export interface AssetReader {
  json(path: string): Promise<Json>;
  image(path: string): Promise<ImageData | null>;
}

const FACES = ['up', 'down', 'west', 'east', 'north', 'south'];
const NORMALS: Triple[] = [[0, 1, 0], [0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]];
const SIZE = 16;
/** In the alpha of textures. */
const HOLE = 0;
const PLAIN = 128;
const PAINTED = 255;
const NOTHING: Shape = { parts: [], isOpaque: false };

const FIXED: Record<string, Rgb> = {
  birch_leaves: [128, 167, 85], spruce_leaves: [97, 153, 97], lily_pad: [32, 128, 48], redstone_wire: [150, 0, 0],
  attached_melon_stem: [224, 199, 28], attached_pumpkin_stem: [224, 199, 28], melon_stem: [128, 199, 28], pumpkin_stem: [128, 199, 28],
};

/** Blocks that Minecraft draws in its code, and what stands in for them: a texture and a box. */
const OWN: [RegExp, (name: string, color: string) => string, Triple, Triple][] = [
  [/^water$/, () => 'water_still', [0, 0, 0], [16, 14, 16]],
  [/^lava$/, () => 'lava_still', [0, 0, 0], [16, 14, 16]],
  [/ender_chest$/, () => 'obsidian', [1, 0, 1], [15, 14, 15]],
  [/copper_chest$/, () => 'copper_block', [1, 0, 1], [15, 14, 15]],
  [/chest$/, () => 'oak_planks', [1, 0, 1], [15, 14, 15]],
  [/_bed$/, (_name, color) => `${color}_wool`, [0, 3, 0], [16, 9, 16]],
  [/shulker_box$/, name => name, [0, 0, 0], [16, 16, 16]],
  [/decorated_pot$/, () => 'terracotta', [1, 0, 1], [15, 16, 15]],
  [/(skull|_head)$/, () => 'bone_block_side', [4, 0, 4], [12, 8, 12]],
  [/end_portal$/, () => 'black_concrete', [0, 6, 0], [16, 12, 16]],
];
const INVISIBLE = /(_sign|banner|^air|_air|^structure_void|^barrier|^light|^moving_piston)$/;

/** Turns a point or a direction like a blockstate says: first around X, then around Y, in quarters. */
function turn([x, y, z]: Triple, aroundX: number, aroundY: number): Triple {
  for (let i = 0; i < aroundX; i += 1) [y, z] = [z, -y];
  for (let i = 0; i < aroundY; i += 1) [x, z] = [-z, x];
  return [x, y, z];
}
const quarters = (degrees: Json) => (((typeof degrees === 'number' ? Math.round(degrees / 90) : 0) % 4) + 4) % 4;
const faceTowards = (normal: Triple) => NORMALS.findIndex(other => other.every((value, i) => value === normal[i]));

/** Where a point of a face is on its texture, if its model does not say: like Minecraft lays it out. */
function flat(face: number, [x, y, z]: Triple): [number, number] {
  switch (face) {
    case 0: return [x, z];
    case 1: return [x, 16 - z];
    case 2: return [z, 16 - y];
    case 3: return [16 - z, 16 - y];
    case 4: return [16 - x, 16 - y];
    default: return [x, 16 - y];
  }
}

function fits(when: Json, properties: Record<string, string>): boolean {
  const { OR, AND, ...rest } = asObject(when);
  if (Array.isArray(OR)) return OR.some(other => fits(other, properties));
  if (Array.isArray(AND)) return AND.every(other => fits(other, properties));
  return Object.entries(rest).every(([key, value]) => {
    const isNot = String(value).startsWith('!');
    return String(value).replace('!', '').split('|').includes(properties[key] ?? '') !== isNot;
  });
}

const firstOf = (json: Json): JsonObject => asObject(Array.isArray(json) ? json[0] : json);

export class Shapes {
  /** Textures as they are used on faces, whose alpha says where there are holes and paint. */
  readonly layers: TextureLayer[] = [];
  private readonly assets: AssetReader;
  private readonly shapes = new Map<string, Promise<Shape>>();
  private readonly images = new Map<string, Promise<ImageData | null>>();
  private readonly models = new Map<string, Promise<{ textures: Record<string, string>; elements: JsonObject[] }>>();
  private readonly states = new Map<string, Promise<Json>>();
  private readonly known = new Map<string, Omit<Face, 'paint'>>();

  private readonly maxLayers: number;

  /** Makes no more than `maxLayers` textures, as graphics cards only take so many. */
  constructor(assets: AssetReader, maxLayers: number) {
    this.assets = assets;
    this.maxLayers = maxLayers;
  }

  of(state: BlockState): Promise<Shape> {
    const key = stateKey(state);
    let shape = this.shapes.get(key);
    if (!shape) this.shapes.set(key, (shape = this.load(state).catch(() => NOTHING)));
    return shape;
  }

  private image(texture: string): Promise<ImageData | null> {
    let image = this.images.get(texture);
    if (!image) {
      const [namespace, path] = splitId(texture);
      this.images.set(texture, (image = this.assets.image(`assets/${namespace}/textures/${path}.png`)));
    }
    return image;
  }

  private model(id: string, depth = 0): Promise<{ textures: Record<string, string>; elements: JsonObject[] }> {
    let model = this.models.get(id);
    if (!model) {
      this.models.set(id, (model = (async () => {
        const [namespace, path] = splitId(id);
        const { parent, textures: own, elements } = asObject(await this.assets.json(`assets/${namespace}/models/${path}.json`));
        const base = typeof parent === 'string' && !parent.includes('builtin/') && depth < 10 ? await this.model(parent, depth + 1) : { textures: {}, elements: [] };
        const textures = { ...base.textures };
        for (const [key, value] of Object.entries(asObject(own))) {
          // Newer versions may wrap the name of a texture.
          const texture = typeof value === 'string' ? value : asObject(value).sprite;
          if (typeof texture === 'string') textures[key] = texture;
        }
        return { textures, elements: Array.isArray(elements) ? elements.map(asObject) : base.elements };
      })()));
    }
    return model;
  }

  private async load({ name: id, properties }: BlockState): Promise<Shape> {
    const [namespace, name] = splitId(id);
    if (INVISIBLE.test(name)) return NOTHING;
    const paint: Paint = name === 'water' ? 'water' : /leaves|vine/.test(name) ? 'foliage' : 'grass';
    const fixed = FIXED[name];
    const own = namespace === 'minecraft' ? OWN.find(([pattern]) => pattern.test(name)) : undefined;
    if (own) {
      const [, texture, from, to] = own;
      const image = await this.image(`minecraft:block/${texture(name, name.replace(/_bed$/, ''))}`);
      if (!image) return NOTHING;
      const faces = FACES.map((_, face) => this.bake(image, face, from, to, null, 0, 0, 0, name === 'water', undefined, paint));
      return { parts: [{ from, to, faces }], isOpaque: from.every(value => value === 0) && to.every(value => value === 16) };
    }

    let json = this.states.get(id);
    if (!json) this.states.set(id, (json = this.assets.json(`assets/${namespace}/blockstates/${name}.json`)));
    const { variants, multipart } = asObject(await json);
    const applied: JsonObject[] = [];
    if (Array.isArray(multipart)) {
      for (const { when, apply } of multipart.map(asObject)) if (when === undefined || fits(when, properties)) applied.push(firstOf(apply));
    } else {
      const matches = (key: string) => key === '' || key.split(',').every(pair => {
        const [property, value] = pair.split('=');
        return properties[property] === undefined || properties[property] === value;
      });
      const found = Object.entries(asObject(variants)).find(([key]) => matches(key));
      if (found) applied.push(firstOf(found[1]));
    }

    const parts: Part[] = [];
    for (const { model, x, y, uvlock } of applied) {
      if (typeof model !== 'string') continue;
      const { textures, elements } = await this.model(model);
      const [aroundX, aroundY] = [quarters(x), quarters(y)];
      const textureOf = (reference: Json): string | null => {
        let texture = typeof reference === 'string' ? reference : null;
        for (let i = 0; texture?.startsWith('#') && i < 8; i += 1) texture = textures[texture.slice(1)] ?? null;
        return texture && !texture.startsWith('#') ? texture : null;
      };
      for (const { from: a, to: b, faces: given } of elements) {
        if (!Array.isArray(a) || !Array.isArray(b)) continue;
        const middle = (point: number[]) => turn(point.map(value => value - 8) as Triple, aroundX, aroundY).map(value => Math.round(value + 8)) as Triple;
        const [p, q] = [middle(a as number[]), middle(b as number[])];
        const from = p.map((value, i) => Math.min(value, q[i])) as Triple;
        const to = p.map((value, i) => Math.max(value, q[i])) as Triple;
        const faces: (Face | null)[] = FACES.map(() => null);
        const same = parts.find(part => part.from.join() === from.join() && part.to.join() === to.join());
        for (const [side, value] of Object.entries(asObject(given))) {
          const { texture, uv, rotation, tintindex } = asObject(value);
          const original = FACES.indexOf(side);
          const name2 = textureOf(texture);
          const image = name2 && await this.image(name2);
          if (original < 0 || !image) continue;
          const face = faceTowards(turn(NORMALS[original], aroundX, aroundY));
          const under = same?.faces[face];
          faces[face] = this.bake(
            image, face, from, to,
            uvlock === true ? null : { original, from: a as Triple, to: b as Triple, uv: Array.isArray(uv) ? uv as number[] : null },
            quarters(rotation), aroundX, aroundY, typeof tintindex === 'number' && tintindex >= 0 && !fixed, typeof tintindex === 'number' ? fixed : undefined, paint, under,
          );
          if (same && faces[face]) {
            same.faces[face] = faces[face];
            faces[face] = null;
          }
        }
        if (faces.some(Boolean)) parts.push({ from, to, faces });
      }
    }
    const isOpaque = parts.some(({ from, to, faces }) =>
      from.every(value => value === 0) && to.every(value => value === 16) && faces.every(face => face && !this.hasHoles(face.layer)));
    return { parts, isOpaque };
  }

  private readonly holes: boolean[] = [];

  hasHoles(layer: number): boolean {
    return this.holes[layer];
  }

  private mostAlike(data: Uint8ClampedArray): number {
    let best = 0;
    let least = Infinity;
    this.layers.forEach((layer, index) => {
      let difference = 0;
      for (let i = 0; i < data.length && difference < least; i += 1) difference += (data[i] - layer.data[i]) ** 2;
      if (difference < least) [best, least] = [index, difference];
    });
    return best;
  }

  /** Draws a face the way it lies in its block, as that is how faces are textured. */
  private bake(
    image: ImageData, face: number, from: Triple, to: Triple,
    source: { original: number; from: Triple; to: Triple; uv: number[] | null } | null,
    rotation: number, aroundX: number, aroundY: number, isPainted: boolean, fixed: Rgb | undefined, paint: Paint, under?: Face | null,
  ): Face {
    const size = Math.min(image.width, image.height);
    const data = new Uint8ClampedArray(SIZE * SIZE * 4);
    if (under) data.set(this.layers[under.layer].data);
    const mod = (value: number) => ((value % 16) + 16) % 16;
    const normal = NORMALS[face];
    const axis = normal.findIndex(value => value !== 0);
    const sum = [0, 0, 0];
    let count = 0;
    let isHoly = false;
    for (let v = 0; v < SIZE; v += 1) {
      for (let u = 0; u < SIZE; u += 1) {
        const across = u + 0.5;
        const down = v + 0.5;
        const point: Triple = axis === 1 ? [across, 0, down] : axis === 0 ? [0, 16 - down, across] : [across, 16 - down, 0];
        point[axis] = normal[axis] > 0 ? to[axis] : from[axis];
        const isInside = point.every((value, i) => i === axis || (value > from[i] && value < to[i]));
        let s: number;
        let t: number;
        if (!source) [s, t] = flat(face, point);
        else {
          // Back to how the model has it.
          const centered = point.map(value => value - 8) as Triple;
          const back = turn(turn(centered, 0, (4 - aroundY) % 4), (4 - aroundX) % 4, 0).map(value => value + 8) as Triple;
          const [a, b] = [flat(source.original, source.from), flat(source.original, source.to)];
          const [s0, s1, t0, t1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
          [s, t] = flat(source.original, back);
          if (source.uv || rotation > 0) {
            let [fs, ft] = [s1 > s0 ? (s - s0) / (s1 - s0) : 0, t1 > t0 ? (t - t0) / (t1 - t0) : 0];
            for (let i = 0; i < rotation; i += 1) [fs, ft] = [ft, 1 - fs];
            const [u0, v0, u1, v1] = source.uv ?? [s0, t0, s1, t1];
            s = u0 + fs * (u1 - u0);
            t = v0 + ft * (v1 - v0);
          }
        }
        const at = (Math.min(size - 1, Math.floor((mod(t) * size) / 16)) * image.width + Math.min(size - 1, Math.floor((mod(s) * size) / 16))) * 4;
        const to4 = (v * SIZE + u) * 4;
        if (image.data[at + 3] < 100) {
          if (isInside && data[to4 + 3] === HOLE) isHoly = true;
          continue;
        }
        for (let c = 0; c < 3; c += 1) data[to4 + c] = fixed ? (image.data[at + c] * fixed[c]) / 255 : image.data[at + c];
        data[to4 + 3] = isPainted ? PAINTED : PLAIN;
        if (!isInside) continue;
        count += 1;
        for (let c = 0; c < 3; c += 1) sum[c] += data[to4 + c];
      }
    }
    const color = sum.map(value => value / Math.max(1, count)) as unknown as Rgb;
    // Holes get the color around them, so that nothing else shines through from afar.
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] === HOLE) for (let c = 0; c < 3; c += 1) data[i + c] = color[c];
    const key = `${isHoly} ${String.fromCharCode(...data)}`;
    let known = this.known.get(key);
    if (!known) {
      if (this.layers.length < this.maxLayers) {
        known = { layer: this.layers.push({ size: SIZE, data }) - 1, color };
        this.holes.push(isHoly);
      } else known = { layer: this.mostAlike(data), color };
      this.known.set(key, known);
    }
    return { ...known, paint: isPainted || (under && under.paint !== 'none') ? paint : 'none' };
  }
}
