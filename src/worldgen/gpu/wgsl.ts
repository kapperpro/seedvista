/**
 * Compiles density functions into shader code (WGSL), so that the graphics card can evaluate them. Numbers there only
 * have 32 bits, which is plenty for terrain that is not millions of blocks away.
 */
import { DensityFunction } from 'deepslate/worldgen';
import { Compiler, type Node } from '../compileDensity.ts';
import { FastBlendedNoise, FastNormalNoise, type Octave } from '../fastNoise.ts';

const D = DensityFunction;

/** Where code is being added to. */
interface Place {
  lines: string[];
  /** The same place outside of all conditions. */
  root?: Place;
  /** Values already computed, in this block and those around it. */
  known: Map<string, string>[];
  /** Code that runs once per column, where Y is 0. */
  isFlat: boolean;
  /** Whether interpolated values are given; otherwise the functions themselves are evaluated. */
  isInterpolated: boolean;
}

function float(value: number): string {
  const text = Number.isInteger(value) && Math.abs(value) < 1e15 ? value.toFixed(1) : String(Math.fround(value));
  return value < 0 ? `(${text})` : text;
}

/** In one tree of splines. */
const MAX_SPLINES = 256;
const MAX_SPLINE_INPUTS = 16;
/** Noises computed in one loop. */
const MAX_BATCH = 32;

const LIBRARY = `
struct Octave { offset: vec3f, frequency: f32, amplitude: f32 }
@group(0) @binding(0) var<storage, read> octaves: array<Octave>;
@group(0) @binding(1) var<storage, read> permutations: array<u32>;
@group(0) @binding(4) var<storage, read> splineTable: array<vec4f>;
struct Call { position: vec3f, first: u32, last: u32 }
var<private> BATCH: array<Call, ${MAX_BATCH}>;
var<private> RESULT: array<f32, ${MAX_BATCH}>;
var<private> SPLINE_INPUT: array<f32, ${MAX_SPLINE_INPUTS}>;
var<private> SPLINE: array<f32, ${MAX_SPLINES}>;
/** Always 1, but as compilers do not know that, they cannot unroll loops, which takes long. */
var<private> ONE: u32;
var<private> X: f32;
var<private> Z: f32;
/** Makes blended noise as large as it can be. */
var<private> LOOSE: bool;
fn gradient(hash: u32, d: vec3f) -> f32 {
  let h = hash & 15u;
  let u = select(d.y, d.x, h < 8u);
  let v = select(select(d.z, d.x, h == 12u || h == 14u), d.y, h < 4u);
  return select(u, -u, (h & 1u) != 0u) + select(v, -v, (h & 2u) != 0u);
}
// Entries of permutations hold two neighbours each.
fn lattice(octave: u32, i: vec3i, d: vec3f, fade: vec3f) -> f32 {
  let base = octave * 256u;
  let a = permutations[base + u32(i.x & 255)];
  let s = permutations[base + u32((i32(a & 255u) + i.y) & 255)];
  let t = permutations[base + u32((i32(a >> 8u) + i.y) & 255)];
  let h00 = permutations[base + u32((i32(s & 255u) + i.z) & 255)];
  let h01 = permutations[base + u32((i32(s >> 8u) + i.z) & 255)];
  let h10 = permutations[base + u32((i32(t & 255u) + i.z) & 255)];
  let h11 = permutations[base + u32((i32(t >> 8u) + i.z) & 255)];
  let e = fade * fade * fade * (fade * (fade * 6.0 - 15.0) + 10.0);
  let near = vec4f(gradient(h00, d), gradient(h10, d - vec3f(1.0, 0.0, 0.0)), gradient(h01, d - vec3f(0.0, 1.0, 0.0)), gradient(h11, d - vec3f(1.0, 1.0, 0.0)));
  let far = vec4f(gradient(h00 >> 8u, d - vec3f(0.0, 0.0, 1.0)), gradient(h10 >> 8u, d - vec3f(1.0, 0.0, 1.0)), gradient(h01 >> 8u, d - vec3f(0.0, 1.0, 1.0)), gradient(h11 >> 8u, d - vec3f(1.0, 1.0, 1.0)));
  let n = mix(near, far, e.z);
  let m = mix(n.xz, n.yw, e.x);
  return mix(m.x, m.y, e.y);
}
fn perlin(octave: u32, position: vec3f) -> f32 {
  let c = floor(position);
  let d = position - c;
  return lattice(octave, vec3i(c), d, d);
}
fn smeared(octave: u32, p: vec3f, scale: f32, limit: f32) -> f32 {
  let position = p + octaves[octave].offset;
  let c = floor(position);
  let d = position - c;
  let t = select(d.y, limit, limit >= 0.0 && limit < d.y);
  return lattice(octave, vec3i(c), vec3f(d.x, d.y - floor(t / scale + 1e-7) * scale, d.z), d);
}
fn noise(first: u32, last: u32, p: vec3f) -> f32 {
  var sum = 0.0;
  for (var i = first; i < last; i++) {
    let octave = octaves[i];
    sum += octave.amplitude * perlin(i, p * octave.frequency + octave.offset);
  }
  return sum;
}
fn blended(main: u32, p: vec3f, f: vec3f, smear: f32, mainSmear: f32) -> f32 {
  if (LOOSE) { return 1.5; }
  var blend = 0.0;
  // The finest octaves hardly matter, and are too fine for 32-bit numbers.
  var factor = 0.5;
  for (var i = 1u; i < 8u * ONE; i++) {
    blend += smeared(main + i, f * factor, mainSmear * factor, f.y * factor) / factor;
    factor *= 0.5;
  }
  blend = (blend / 10.0 + 1.0) / 2.0;
  var low = 0.0;
  var high = 0.0;
  factor = 1.0 / 64.0;
  for (var i = 6u; i < 16u * ONE; i++) {
    if (blend < 1.0) { low += smeared(main + 8u + i, p * factor, smear * factor, p.y * factor) / factor; }
    if (blend > 0.0) { high += smeared(main + 24u + i, p * factor, smear * factor, p.y * factor) / factor; }
    factor *= 0.5;
  }
  return mix(low, high, clamp(blend, 0.0, 1.0)) / 65536.0;
}
fn slide(y: f32, fromY: f32, toY: f32, a: f32, b: f32) -> f32 { return mix(a, b, clamp((y - fromY) / (toY - fromY), 0.0, 1.0)); }
fn squeeze(value: f32) -> f32 { let c = clamp(value, -1.0, 1.0); return c / 2.0 - c * c * c / 24.0; }
fn segment(c: f32, loc0: f32, loc1: f32, der0: f32, der1: f32, val0: f32, val1: f32) -> f32 {
  let t = (c - loc0) / (loc1 - loc0);
  let a = der0 * (loc1 - loc0) - (val1 - val0);
  let b = -der1 * (loc1 - loc0) + (val1 - val0);
  return mix(val0, val1, t) + t * (1.0 - t) * mix(a, b, t);
}
fn splinePoint(at: u32) -> vec3f {
  let point = splineTable[at];
  return vec3f(point.x, point.y, select(point.z, SPLINE[u32(max(point.w, 0.0))], point.w >= 0.0));
}
fn splines(first: u32, last: u32) -> f32 {
  var result = 0.0;
  for (var s = first; s < last; s++) {
    let head = splineTable[s];
    let c = SPLINE_INPUT[u32(head.x)];
    let start = u32(head.y);
    let end = start + u32(head.z) - 1u;
    var at = start;
    while (at < end && c >= splineTable[at + 1u].x) { at++; }
    let a = splinePoint(at);
    if (at == end || c < a.x) { result = a.z + a.y * (c - a.x); }
    else {
      let b = splinePoint(at + 1u);
      result = segment(c, a.x, b.x, a.y, b.y, a.z, b.z);
    }
    SPLINE[s - first] = result;
  }
  return result;
}
fn corner(hash: u32, x: f32, z: f32) -> f32 {
  let t = max(0.0, 0.5 - x * x - z * z);
  return t * t * t * t * gradient(hash % 12u, vec3f(x, z, 0.0));
}
fn simplex(octave: u32, x: i32, z: i32) -> f32 {
  let skew = f32(x + z) * 0.3660254037844386;
  let i = x + i32(floor(skew));
  let j = z + i32(floor(skew));
  let back = f32(i + j) * 0.21132486540518713;
  let x0 = f32(x - i) + back;
  let z0 = f32(z - j) + back;
  let a = select(0, 1, x0 > z0);
  let b = 1 - a;
  let base = octave * 256u;
  let near = permutations[base + u32(j & 255)];
  let h0 = permutations[base + u32((i + i32(near & 255u)) & 255)];
  let h1 = permutations[base + u32((i + a + i32((near >> (u32(b) * 8u)) & 255u)) & 255)];
  let h2 = permutations[base + u32((i + 1 + i32(near >> 8u)) & 255)];
  const G = 0.21132486540518713;
  return 70.0 * (corner(h0 & 255u, x0, z0) + corner(h1 & 255u, x0 - f32(a) + G, z0 - f32(b) + G)
    + corner(h2 & 255u, x0 - 1.0 + 2.0 * G, z0 - 1.0 + 2.0 * G));
}
// See endIslands in fastNoise.ts.
fn endIslands(octave: u32) -> f32 {
  let x = i32(X / 8.0);
  let z = i32(Z / 8.0);
  var height = clamp(100.0 - length(vec2f(f32(x), f32(z))) * 8.0, -100.0, 80.0);
  let reach = 12 * i32(ONE);
  for (var i = -reach; i <= reach; i++) {
    for (var j = -reach; j <= reach; j++) {
      let island = vec2i(x / 2 + i, z / 2 + j);
      let place = vec2f(island);
      if (dot(place, place) <= 4096.0 || simplex(octave, island.x, island.y) >= -0.9) { continue; }
      let size = f32(i32(f32(abs(island.x) * 3439) + f32(abs(island.y) * 147)) % 13 + 9);
      height = max(height, clamp(100.0 - length(vec2f(f32(x % 2 - i * 2), f32(z % 2 - j * 2))) * size, -100.0, 80.0));
    }
  }
  return (height - 8.0) / 128.0;
}
fn rarity1(input: f32) -> f32 {
  return select(select(select(2.0, 1.5, input < 0.5), 1.0, input < 0.0), 0.75, input < -0.5);
}
fn rarity2(input: f32) -> f32 {
  return select(select(select(select(3.0, 2.0, input < 0.75), 1.0, input < 0.5), 0.75, input < -0.5), 0.5, input < -0.75);
}
`;

/** Puts calls of `noise` that do not depend on each other into loops. Each line must stand on its own. */
function batched(lines: string[]): string {
  const levels = new Map<string, number>();
  const plain: string[][] = [];
  const noises: { name: string; range: string; position: string }[][] = [];
  for (const line of lines) {
    const level = Math.max(0, ...(line.match(/\b[vF]\d+\b/g) ?? []).map(name => levels.get(name) ?? 0));
    const noise = /^(\w+) = noise\((\d+u, \d+u), (.*)\);$/.exec(line);
    if (noise) {
      const [, name, range, position] = noise;
      (noises[level] ??= []).push({ name, range, position });
      levels.set(name, level + 1);
    } else {
      (plain[level] ??= []).push(line);
      for (const [, name] of line.matchAll(/\b([vF]\d+) = /g)) levels.set(name, level);
    }
  }
  const code: string[] = [];
  for (let level = 0; level < Math.max(plain.length, noises.length); level += 1) {
    code.push(...(plain[level] ?? []));
    const batch = noises[level] ?? [];
    for (let from = 0; from < batch.length; from += MAX_BATCH) {
      const part = batch.slice(from, from + MAX_BATCH);
      part.forEach(({ range, position }, i) => code.push(`BATCH[${i}] = Call(${position}, ${range});`));
      code.push(`for (var i = 0u; i < ${part.length}u * ONE; i++) { RESULT[i] = noise(BATCH[i].first, BATCH[i].last, BATCH[i].position); }`);
      part.forEach(({ name }, i) => code.push(`${name} = RESULT[${i}];`));
    }
  }
  return code.join('\n');
}

/** Shader code with the numbers it needs. */
export interface Shader {
  /** Defines setup(), inner(y) giving INNERn, extra(y) giving EXTRAn, and outer(y, inner values…). */
  code: string;
  inners: number;
  /** Whether more blended noise never means less terrain. */
  isMonotonic: boolean;
  /** Whether outer() only combines inner values and Y, so that it can be called for every single block. */
  isOuterCheap: boolean;
  octaves: Float32Array<ArrayBuffer>;
  permutations: Uint32Array<ArrayBuffer>;
  splines: Float32Array<ArrayBuffer>;
}

/** Throws if there is something the graphics card cannot do. */
export class ShaderCompiler extends Compiler {
  /** Per spline: which input it is for, and where its points are and how many. Per point: location, derivative, and value or spline. */
  private readonly splineTable: number[] = [];
  private readonly octaveList: { octave: Octave; frequency: number; amplitude: number }[] = [];
  private readonly noiseRanges = new Map<unknown, string>();
  private readonly blendedStarts = new Map<unknown, { start: number; noise: FastBlendedNoise }>();
  private readonly setupPlace: Place = { lines: [], known: [new Map()], isFlat: true, isInterpolated: false };

  shader(root: DensityFunction, extras: DensityFunction[]): Shader {
    const block: Place = { lines: [], known: [new Map()], isFlat: false, isInterpolated: true };
    const result = this.value(root, block);
    const bodies: string[] = [];
    const inners = this.inners as Node[];
    const outer = batched(block.lines);
    bodies.push(`fn outer(${['y: f32', ...inners.map((_, k) => `i${k}: f32`)].join(', ')}) -> f32 {\n${outer}\nreturn ${result};\n}`);
    /** Functions evaluated together, whose values end up in variables. */
    const write = (name: string, prefix: string, nodes: Node[]) => {
      const place: Place = { lines: [], known: [new Map()], isFlat: false, isInterpolated: false };
      const values = nodes.map(node => this.value(node, place));
      bodies.push(
        ...nodes.map((_, k) => `var<private> ${prefix}${k}: f32;`),
        `fn ${name}(y: f32) {\n${batched(place.lines)}\n${values.map((value, k) => `${prefix}${k} = ${value};`).join('\n')}\n}`,
      );
    };
    write('inner', 'INNER', inners.map(node => node.wrapped as Node));
    write('extra', 'EXTRA', extras);
    const octaves = new Float32Array(this.octaveList.length * 8);
    const permutations = new Uint32Array(this.octaveList.length * 256);
    this.octaveList.forEach(({ octave: { p, xo, yo, zo }, frequency, amplitude }, n) => {
      octaves.set([xo, yo, zo, frequency, amplitude], n * 8);
      for (let i = 0; i < 256; i += 1) permutations[n * 256 + i] = p[i] | (p[(i + 1) & 255] << 8);
    });
    return {
      code: [
        LIBRARY, ...Array.from({ length: this.flatCount }, (_, n) => `var<private> F${n}: f32;`),
        `fn setup() {\n${batched(this.setupPlace.lines)}\n}`, ...bodies,
      ].join('\n'),
      inners: inners.length,
      isMonotonic: [root, ...inners.map(node => node.wrapped as Node)].every(node => this.growsWithBlended(node)),
      isOuterCheap: !/\bF\d|\b(noise|blended|endIslands|splines)\(/.test(outer + result),
      octaves,
      permutations,
      splines: new Float32Array(this.splineTable),
    };
  }

  private usesBlended(raw: Node): boolean {
    const node = this.unwrap(raw);
    return node instanceof D.OldBlendedNoise || node instanceof D.Interpolated || this.children(node).some(child => this.usesBlended(child));
  }

  /** Whether a function grows with blended noise, and with interpolated functions. */
  private growsWithBlended(raw: Node): boolean {
    const node = this.unwrap(raw);
    if (!this.usesBlended(node)) return true;
    if (node instanceof D.OldBlendedNoise || node instanceof D.Interpolated) return true;
    if (node instanceof D.Clamp) return this.growsWithBlended((node as Node).input);
    if (node instanceof D.Mapped) {
      return /^(cube|half_negative|quarter_negative|squeeze)$/.test(node.type) && this.growsWithBlended((node as Node).input);
    }
    if (node instanceof D.RangeChoice) {
      return !this.usesBlended(node.input) && this.growsWithBlended(node.whenInRange) && this.growsWithBlended(node.whenOutOfRange);
    }
    if (node instanceof D.Ap2) {
      const both = [node.argument1, node.argument2];
      if (node.type === 'mul' && !both.some(factor => this.isPositive(factor))) return false;
      if (node.type === 'mul' && both.every(factor => this.usesBlended(factor))) return false;
      return both.every(part => this.growsWithBlended(part));
    }
    return false;
  }

  private isPositive(raw: Node): boolean {
    const node = this.unwrap(raw);
    if (node instanceof D.Constant) return node.compute() >= 0;
    return node instanceof D.YClampedGradient && node.fromValue >= 0 && node.toValue >= 0;
  }

  private find(place: Place, key: string): string | undefined {
    for (let i = place.known.length - 1; i >= 0; i -= 1) {
      const name = place.known[i].get(key);
      if (name !== undefined) return name;
    }
    return undefined;
  }

  /** Adds code computing the value of a function, and returns its name. */
  private value(raw: Node, place: Place): string {
    const node = this.unwrap(raw);
    if (node instanceof D.Constant) return float(node.compute());
    if (node instanceof D.FlatCache) return this.value((node as Node).wrapped, this.setupPlace);
    if (node instanceof D.Interpolated) {
      if (!place.isInterpolated) return this.value((node as Node).wrapped, place);
      let k = this.inners.indexOf(node);
      if (k < 0) k = this.inners.push(node) - 1;
      return `i${k}`;
    }
    if (!place.isFlat && !this.variesWithY(node)) return this.value(node, this.setupPlace);
    const key = `node ${this.id(node)}`;
    const known = this.find(place, key);
    if (known !== undefined) return known;
    const code = this.code(node, place);
    // Separate nodes often compute the same thing.
    let name = this.find(place, code);
    if (name === undefined) {
      name = this.store(place, code);
      place.known[place.known.length - 1].set(code, name);
    }
    place.known[place.known.length - 1].set(key, name);
    return name;
  }

  private store(place: Place, code: string): string {
    const name = this.declare(place);
    place.lines.push(`${name} = ${code};`);
    return name;
  }

  private declare(place: Place): string {
    if (place.isFlat) return `F${this.flatCount++}`;
    const name = `v${(this.names += 1)}`;
    place.lines.push(`var ${name}: f32;`);
    return name;
  }

  /** Code that only runs under some condition. */
  private branch(place: Place, node: Node, target: string): string {
    const inner: Place = { ...place, lines: [], known: [...place.known, new Map()], root: place.root ?? place };
    const value = this.value(node, inner);
    return [...inner.lines, `${target} = ${value};`].join('\n');
  }

  /**
   * Adds code for a noise. That is never conditional, so that all noises can be computed in a few loops: for every
   * call, the graphics driver would compile the whole function again.
   */
  private noiseValue(noise: Node, position: (place: Place) => string, place: Place): string {
    const root = place.root ?? place;
    return this.storeOnce(root, `noise(${this.noiseRange(noise)}, ${position(root)})`);
  }

  private storeOnce(place: Place, code: string): string {
    const known = place.known[0].get(code);
    if (known !== undefined) return known;
    const name = this.store(place, code);
    place.known[0].set(code, name);
    return name;
  }

  private noiseRange(noise: Node): string {
    let range = this.noiseRanges.get(noise);
    if (range === undefined) {
      const { octaves, frequencies, amplitudes } = new FastNormalNoise(noise);
      const start = this.octaveList.length;
      octaves.forEach((octave, i) => this.octaveList.push({ octave, frequency: frequencies[i], amplitude: amplitudes[i] }));
      range = `${start}u, ${this.octaveList.length}u`;
      this.noiseRanges.set(noise, range);
    }
    return range;
  }

  private code(node: Node, place: Place): string {
    const y = place.isFlat ? '0.0' : 'y';
    const of = (child: Node) => this.value(child, place);

    if (node instanceof D.OldBlendedNoise) {
      const { blendedNoise } = node as Node;
      if (!blendedNoise) return '0.0';
      let entry = this.blendedStarts.get(blendedNoise);
      if (!entry) {
        entry = { start: this.octaveList.length, noise: new FastBlendedNoise(blendedNoise) };
        this.blendedStarts.set(blendedNoise, entry);
        const { main, min, max } = entry.noise;
        for (const octave of [...main, ...min, ...max]) this.octaveList.push({ octave, frequency: 1, amplitude: 1 });
      }
      const { start, noise } = entry;
      if (noise.main.length !== 8 || noise.min.length !== 16 || noise.smear === 0) throw new Error('Unusual blended noise');
      const p = `vec3f(X * ${float(noise.xzMultiplier)}, ${y} * ${float(noise.yMultiplier)}, Z * ${float(noise.xzMultiplier)})`;
      const f = `vec3f(X * ${float(noise.xzMultiplier / noise.xzFactor)}, ${y} * ${float(noise.yMultiplier / noise.yFactor)}, Z * ${float(noise.xzMultiplier / noise.xzFactor)})`;
      return `blended(${start}u, ${p}, ${f}, ${float(noise.smear)}, ${float(noise.smear / noise.yFactor)})`;
    }
    if (node instanceof D.ShiftedNoise) {
      if (!node.noise) return '0.0';
      const raw = node as Node;
      return this.noiseValue(raw.noise, root => {
        const [sx, sy, sz] = [raw.shiftX, raw.shiftY, raw.shiftZ].map(shift => this.value(shift, root));
        return `vec3f(X * ${float(raw.xzScale)} + ${sx}, ${y} * ${float(raw.yScale)} + ${sy}, Z * ${float(raw.xzScale)} + ${sz})`;
      }, place);
    }
    if (node instanceof D.Noise) {
      if (!node.noise) return '0.0';
      const { xzScale, yScale } = node;
      return this.noiseValue(node.noise, () => `vec3f(X * ${float(xzScale)}, ${y} * ${float(yScale)}, Z * ${float(xzScale)})`, place);
    }
    if (node instanceof D.ShiftNoise) {
      const { offsetNoise } = node as Node;
      if (!offsetNoise) return '0.0';
      const position = node instanceof D.ShiftA ? 'X * 0.25, 0.0, Z * 0.25'
        : node instanceof D.ShiftB ? 'Z * 0.25, X * 0.25, 0.0'
          : `X * 0.25, ${y} * 0.25, Z * 0.25`;
      return `(${this.noiseValue(offsetNoise, () => `vec3f(${position})`, place)} * 4.0)`;
    }
    if (node instanceof D.WeirdScaledSampler) {
      const raw = node as Node;
      if (!raw.noise) return '0.0';
      const root = place.root ?? place;
      const rarity = this.storeOnce(root, `${raw.rarityValueMapper === 'type_2' ? 'rarity2' : 'rarity1'}(${this.value(raw.input, root)})`);
      return `(${rarity} * abs(${this.noiseValue(raw.noise, () => `vec3f(X, ${y}, Z) / ${rarity}`, place)}))`;
    }
    if (node instanceof D.EndIslands) {
      const { p, xo, yo, zo } = (node as Node).islandNoise;
      this.octaveList.push({ octave: { p, xo, yo, zo } as Octave, frequency: 1, amplitude: 1 });
      return `endIslands(${this.octaveList.length - 1}u)`;
    }
    if (node instanceof D.YClampedGradient) {
      return `slide(${y}, ${float(node.fromY)}, ${float(node.toY)}, ${float(node.fromValue)}, ${float(node.toValue)})`;
    }
    if (node instanceof D.Clamp) {
      const { min, max, input } = node as Node;
      return `clamp(${of(input)}, ${float(min)}, ${float(max)})`;
    }
    if (node instanceof D.Mapped) {
      const v = of((node as Node).input);
      switch (node.type) {
        case 'abs': return `abs(${v})`;
        case 'squeeze': return `squeeze(${v})`;
        case 'invert': return `(1.0 / ${v})`;
        case 'square': return `(${v} * ${v})`;
        case 'cube': return `(${v} * ${v} * ${v})`;
        case 'half_negative': return `select(${v} * 0.5, ${v}, ${v} > 0.0)`;
        case 'quarter_negative': return `select(${v} * 0.25, ${v}, ${v} > 0.0)`;
        default: throw new Error(`Unknown function ${String(node.type)}`);
      }
    }
    if (node instanceof D.RangeChoice) {
      const input = of(node.input);
      const result = this.declare(place);
      const [inside, outside] = [node.whenInRange, node.whenOutOfRange].map(choice => this.branch(place, choice, result));
      place.lines.push(`if (${input} >= ${float(node.minInclusive)} && ${input} < ${float(node.maxExclusive)}) {\n${inside}\n} else {\n${outside}\n}`);
      return result;
    }
    if (node instanceof D.Ap2) {
      const a = of(node.argument1);
      const b = of(node.argument2);
      if (node.type === 'add') return `(${a} + ${b})`;
      if (node.type === 'mul') return `(${a} * ${b})`;
      return `${node.type}(${a}, ${b})`;
    }
    if (node instanceof D.Spline) return this.splineCode((node as Node).spline, place);
    throw new Error(`Unknown function ${(node as Node)?.constructor?.name}`);
  }

  /**
   * Splines are a table rather than code: nested as they are, compiling them would take the graphics driver very long.
   * A spline comes after the ones it refers to.
   */
  private splineCode(root: Node, place: Place): string {
    if (root.coordinate === undefined) return float(root.compute());
    const coordinates: string[] = [];
    const list: { coordinate: number; points: number[] }[] = [];
    const known = new Map<string, number>();
    const add = (spline: Node): number => {
      const { locations, values, derivatives } = spline as { locations: number[]; values: Node[]; derivatives: number[] };
      const points = locations.flatMap((location, i) => {
        const isConstant = values[i].coordinate === undefined;
        return [location, derivatives[i], isConstant ? values[i].compute() : 0, isConstant ? -1 : add(values[i])];
      });
      const name = this.value(spline.coordinate, place);
      let coordinate = coordinates.indexOf(name);
      if (coordinate < 0) coordinate = coordinates.push(name) - 1;
      const key = `${coordinate} ${points.join()}`;
      let index = known.get(key);
      if (index === undefined) {
        index = list.push({ coordinate, points }) - 1;
        known.set(key, index);
      }
      return index;
    };
    add(root);
    if (list.length > MAX_SPLINES || coordinates.length > MAX_SPLINE_INPUTS) throw new Error('Too many splines');
    const first = this.splineTable.length / 4;
    let start = first + list.length;
    for (const { coordinate, points } of list) {
      this.splineTable.push(coordinate, start, points.length / 4, 0);
      start += points.length / 4;
    }
    for (const { points } of list) this.splineTable.push(...points);
    const result = this.declare(place);
    place.lines.push([...coordinates.map((name, i) => `SPLINE_INPUT[${i}] = ${name};`), `${result} = splines(${first}u, ${first + list.length}u);`].join('\n'));
    return result;
  }
}
