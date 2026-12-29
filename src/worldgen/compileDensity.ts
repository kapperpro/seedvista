/**
 * Compiles a deepslate density function into JavaScript made for finding the surface.
 *
 * Most of the work in Minecraft terrain sits inside `interpolated`, which is only evaluated at the corners of a coarse
 * grid ("cells"). The compiled code therefore has two parts: "inner" functions, evaluated at the corner columns, and
 * the "outer" function, evaluated per block from interpolated inner values.
 *
 * Each part also comes as a bound: a cheap interval that certainly contains the value. Where the upper bound is not
 * positive the cell is air, and its noises are never evaluated. That skips nearly all of the sky.
 */
import { DensityFunction, type SimplexNoise } from 'deepslate/worldgen';
import { BLENDED_NOISE_MAX, endIslands, FastBlendedNoise, FastNormalNoise } from './fastNoise.ts';

/** One column of cell corners. Arrays indexed by row hold NaN until computed. */
export interface Corner {
  x: number;
  z: number;
  /** Values that do not depend on Y. */
  flat: Float64Array;
  /** Old blended noise, per row. */
  blended: Float64Array;
  /** Inner values, per row. */
  values: Float64Array;
}

export interface CompiledDensity {
  /** Number of inner (interpolated) functions. */
  inners: number;
  flatSize: number;
  blendedSize: number;
  /** Size of the array `B` in the code. */
  blockFlatSize: number;
  /** The generated code, and what it calls `H` and `R`. */
  source: string;
  helpers: readonly unknown[];
  runtime: typeof RUNTIME;
  /** Makes a corner the current one for the functions below. */
  select(corner: Corner): void;
  /** Fills `flat` of the current corner. */
  setup(): void;
  inner(index: number, row: number): number;
  /** Writes bounds of all inner functions that hold between two rows, without evaluating any 3D noise. */
  innerBounds(fromRow: number, toRow: number, low: Float64Array, high: Float64Array): void;
  /** Tighter bounds, which do evaluate blended noise. */
  innerBoundsTight(row: number, low: Float64Array, high: Float64Array): void;
  outer(x: number, y: number, z: number): number;
  /** An extra function at the current corner. */
  extra(index: number, y: number): number;
  /** Bounds the outer function over Y in [y0, y1], given bounds of the inner functions: 1 if positive, -1 if not, 0 if unknown. */
  outerSign(y0: number, y1: number, low: Float64Array, high: Float64Array): number;
}

// deepslate keeps these fields private.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any;
type Bounds = [low: string, high: string];

/** "corner" code runs at cell corners, "block" code at single blocks. "Flat" variants evaluate at Y = 0. */
type Scope = 'corner' | 'cornerFlat' | 'block' | 'blockFlat';

const D = DensityFunction;

const isCorner = (scope: Scope) => scope.startsWith('corner');
const isFlat = (scope: Scope) => scope.endsWith('Flat');
const flatten = (scope: Scope): Scope => (isCorner(scope) ? 'cornerFlat' : 'blockFlat');

function literal(value: number): string {
  return value < 0 ? `(${value})` : String(value);
}

/** Runtime helpers available to the generated code as `R`. */
const RUNTIME = {
  gradient(y: number, fromY: number, toY: number, from: number, to: number): number {
    const t = (y - fromY) / (toY - fromY);
    return t < 0 ? from : t > 1 ? to : from + t * (to - from);
  },
  squeeze(value: number): number {
    const c = Math.min(1, Math.max(-1, value));
    return c / 2 - (c * c * c) / 24;
  },
  weird1(noise: FastNormalNoise, input: number, x: number, y: number, z: number): number {
    const rarity = input < -0.5 ? 0.75 : input < 0 ? 1 : input < 0.5 ? 1.5 : 2;
    return rarity * Math.abs(noise.sample(x / rarity, y / rarity, z / rarity));
  },
  weird2(noise: FastNormalNoise, input: number, x: number, y: number, z: number): number {
    const rarity = input < -0.75 ? 0.5 : input < -0.5 ? 0.75 : input < 0.5 ? 1 : input < 0.75 ? 2 : 3;
    return rarity * Math.abs(noise.sample(x / rarity, y / rarity, z / rarity));
  },
  /** Minecraft evaluates splines in 32-bit floats. */
  extend(coordinate: number, location: number, value: number, derivative: number): number {
    return Math.fround(value + Math.fround(derivative * Math.fround(coordinate - location)));
  },
  segment(
    coordinate: number, loc0: number, loc1: number, der0: number, der1: number, val0: number, val1: number,
  ): number {
    const { fround } = Math;
    const t = fround(fround(coordinate - loc0) / fround(loc1 - loc0));
    const a = fround(fround(der0 * fround(loc1 - loc0)) - fround(val1 - val0));
    const b = fround(fround(-der1 * fround(loc1 - loc0)) + fround(val1 - val0));
    const base = fround(val0 + fround(t * fround(val1 - val0)));
    const curve = fround(a + fround(t * fround(b - a)));
    return fround(base + fround(fround(t * fround(1 - t)) * curve));
  },
  /**
   * Bounds one segment of a spline: coordinates between `c0` and `c1`, values at its ends between `low` and `high`.
   * The spline is a blend of both end values plus a bulge caused by the derivatives.
   */
  segmentBound(
    c0: number, c1: number, loc0: number, loc1: number, der0: number, der1: number,
    val0: number, val1: number, isHigh: boolean,
  ): number {
    const width = loc1 - loc0;
    const t0 = Math.max(0, (c0 - loc0) / width);
    const t1 = Math.min(1, (c1 - loc0) / width);
    const w0 = t0 * t0 * (3 - 2 * t0);
    const w1 = t1 * t1 * (3 - 2 * t1);
    const a = val0 + (val1 - val0) * w0;
    const b = val0 + (val1 - val0) * w1;
    const pick = isHigh ? Math.max : Math.min;
    let bulge: number;
    if (t1 - t0 < 1e-9) bulge = width * t0 * (1 - t0) * (der0 * (1 - t0) - der1 * t0);
    else {
      // t(1-t)² and t²(1-t) both peak at 4/27.
      bulge = (pick(0, der0 * width) + pick(0, -der1 * width)) * (4 / 27);
    }
    // The spline itself is rounded to 32-bit floats.
    return pick(a, b) + bulge + (isHigh ? 1e-5 : -1e-5);
  },
  /** Bounds the straight line beyond either end of a spline. */
  extendBound(c0: number, c1: number, location: number, value: number, derivative: number, isHigh: boolean): number {
    const a = value + derivative * (c0 - location);
    const b = value + derivative * (c1 - location);
    return (isHigh ? Math.max(a, b) : Math.min(a, b)) + (isHigh ? 1e-5 : -1e-5);
  },
  endIslands(noise: SimplexNoise, x: number, z: number): number {
    return endIslands(noise, x, z);
  },
  generic(fn: DensityFunction, x: number, y: number, z: number): number {
    return fn.compute({ x, y, z });
  },
};

export class Compiler {
  /** Objects used by the generated code, as `H[i]`. */
  readonly helpers: unknown[] = [];
  readonly inners: Node[] = [];
  flatCount = 0;
  blockFlatCount = 0;
  blendedCount = 0;

  protected readonly rows: number;
  protected readonly firstRow: number;
  protected readonly cellHeight: number;

  private remembersRows = true;
  protected names = 0;
  private readonly declarations: string[] = [];
  private readonly setupCode: Record<Scope, string[]> = { corner: [], cornerFlat: [], block: [], blockFlat: [] };
  private readonly memo = new Map<string, string>();
  private readonly ids = new Map<Node, number>();
  private readonly uses = new Map<Node, number>();
  private readonly dependsOnY = new Map<Node, boolean>();
  private readonly helperIndex = new Map<unknown, number>();
  private readonly noises = new Map<unknown, number>();

  constructor(rows: number, firstRow: number, cellHeight: number) {
    this.rows = rows;
    this.firstRow = firstRow;
    this.cellHeight = cellHeight;
  }

  compile(root: DensityFunction, corners: DensityFunction[] = [], extras: DensityFunction[] = []): CompiledDensity {
    this.countUses(root);
    extras.forEach(extra => this.countUses(extra));
    for (const wrapped of corners) {
      this.countUses(wrapped);
      this.inners.push({ wrapped });
    }
    const outer = this.exact(root, 'block');
    // Compiling an inner function never finds further ones: nested `interpolated` evaluates directly at a corner.
    const inner = this.inners.map(node => this.exact(node.wrapped, 'corner'));
    // Extra functions are not tied to rows, so they cannot use what is remembered per row.
    this.remembersRows = false;
    const extra = extras.map(node => this.exact(node, 'corner'));
    this.remembersRows = true;
    const bounds = (tight: boolean) => {
      const code: string[] = [];
      this.inners.forEach((node, k) => {
        const [low, high] = this.bounds(node.wrapped, 'corner', code, new Map(), tight);
        code.push(`lo[${k}]=${low};hi[${k}]=${high};`);
      });
      return code.join('');
    };
    const loose = bounds(false);
    const tight = bounds(true);
    const outerCode: string[] = [];
    const [outerLow, outerHigh] = this.bounds(root, 'block', outerCode, new Map(), false);

    const y = `Y=(row+${this.firstRow})*${this.cellHeight};ROW=row;T++;`;
    const source = `
'use strict';
let X=0,Y=0,Y0=0,Y1=0,Z=0,ROW=0,T=0,C=null,BL=null,x=0,y=0,z=0;
const B=new Float64Array(${this.blockFlatCount + 1});
let columnX=NaN,columnZ=NaN;
let SL=0,SH=0,U=0,lo=null,hi=null;
${this.declarations.join('\n')}
return {
select(c){X=c.x;Z=c.z;C=c.flat;BL=c.blended;},
setup(){${this.setupCode.cornerFlat.join('')}},
inner(k,row){${y}switch(k){${inner.map((code, k) => `case ${k}:return ${code};`).join('')}}return 0;},
extra(k,by){Y=by;T++;switch(k){${extra.map((code, k) => `case ${k}:return ${code};`).join('')}}return 0;},
innerBounds(from,to,l,h){U++;lo=l;hi=h;Y0=(from+${this.firstRow})*${this.cellHeight};Y1=(to+${this.firstRow})*${this.cellHeight};${loose}},
innerBoundsTight(row,l,h){U++;lo=l;hi=h;${y}Y0=Y1=Y;${tight}},
outer(bx,by,bz){
x=bx;y=by;z=bz;T++;
if(x!==columnX||z!==columnZ){columnX=x;columnZ=z;
x=bx>>2<<2;z=bz>>2<<2;${this.setupCode.blockFlat.join('')}x=bx;z=bz;${this.setupCode.block.join('')}}
return ${outer};},
outerSign(y0,y1,l,h){U++;lo=l;hi=h;Y0=y0;Y1=y1;${outerCode.join('')}return ${outerLow}>0?1:${outerHigh}<=0?-1:0;}
};`;
    const build = new Function('H', 'R', 'I', source) as (
      helpers: unknown[], runtime: typeof RUNTIME, interpolate: (k: number) => number,
    ) => Pick<CompiledDensity, 'select' | 'setup' | 'inner' | 'innerBounds' | 'innerBoundsTight' | 'outer' | 'extra' | 'outerSign'>;
    return {
      inners: this.inners.length,
      flatSize: this.flatCount,
      blendedSize: this.blendedCount * this.rows,
      blockFlatSize: this.blockFlatCount + 1,
      source,
      helpers: this.helpers,
      runtime: RUNTIME,
      ...build(this.helpers, RUNTIME, k => this.interpolate(k)),
    };
  }

  /** Reads an inner value interpolated to the current block; set by the caller. */
  interpolate: (k: number) => number = () => 0;

  // ---- graph helpers ----------------------------------------------------------------------------------------------

  protected id(node: Node): number {
    let id = this.ids.get(node);
    if (id === undefined) this.ids.set(node, (id = this.ids.size));
    return id;
  }

  /** Skips nodes that only matter for caching or for upgrading old worlds. */
  protected unwrap(node: Node): Node {
    for (;;) {
      if (node instanceof D.HolderHolder) node = node.holder.value();
      else if (node instanceof D.BlendDensity) node = (node as Node).input;
      else if (node instanceof D.Cache2D || node instanceof D.CacheOnce || node instanceof D.CacheAllInCell) {
        node = (node as Node).wrapped;
      } else return node;
    }
  }

  private splineCoordinates(spline: Node): Node[] {
    return spline.coordinate === undefined
      ? []
      : [spline.coordinate, ...spline.values.flatMap((value: Node) => this.splineCoordinates(value))];
  }

  protected children(node: Node): Node[] {
    if (node instanceof D.FlatCache || node instanceof D.Interpolated) return [(node as Node).wrapped];
    if (node instanceof D.Ap2) return [node.argument1, node.argument2];
    if (node instanceof D.RangeChoice) return [node.input, node.whenInRange, node.whenOutOfRange];
    if (node instanceof D.ShiftedNoise) return [node.shiftX, node.shiftY, node.shiftZ];
    if (node instanceof D.Spline) return this.splineCoordinates((node as Node).spline);
    if (node instanceof D.Clamp || node instanceof D.Mapped || node instanceof D.WeirdScaledSampler) {
      return [(node as Node).input];
    }
    return [];
  }

  private countUses(raw: Node) {
    const node = this.unwrap(raw);
    const count = this.uses.get(node) ?? 0;
    this.uses.set(node, count + 1);
    if (count === 0) this.children(node).forEach(child => this.countUses(child));
  }

  protected variesWithY(raw: Node): boolean {
    const node = this.unwrap(raw);
    let result = this.dependsOnY.get(node);
    if (result === undefined) {
      if (node instanceof D.Constant || node instanceof D.FlatCache || node instanceof D.EndIslands) result = false;
      else if (node instanceof D.ShiftA || node instanceof D.ShiftB) result = false;
      else if (node instanceof D.Noise) {
        result = node.yScale !== 0 || this.children(node).some(child => this.variesWithY(child));
      } else if (
        node instanceof D.Ap2 || node instanceof D.RangeChoice || node instanceof D.Spline
        || node instanceof D.Clamp || node instanceof D.Mapped
      ) {
        result = this.children(node).some(child => this.variesWithY(child));
      } else result = true;
      this.dependsOnY.set(node, result);
    }
    return result;
  }

  private helper(object: unknown): string {
    let index = this.helperIndex.get(object);
    if (index === undefined) {
      index = this.helpers.push(object) - 1;
      this.helperIndex.set(object, index);
    }
    return `H[${index}]`;
  }

  private noise(noise: Node): string {
    let index = this.noises.get(noise);
    if (index === undefined) {
      index = this.helpers.push(new FastNormalNoise(noise)) - 1;
      this.noises.set(noise, index);
    }
    return `H[${index}]`;
  }

  private local(prefix: string, initial = '0'): string {
    const name = `${prefix}${(this.names += 1)}`;
    this.declarations.push(`let ${name}=${initial};`);
    return name;
  }

  // ---- exact values -----------------------------------------------------------------------------------------------

  /** A JavaScript expression for the value of `raw`. */
  private exact(raw: Node, scope: Scope): string {
    const node = this.unwrap(raw);
    if (node instanceof D.Constant) return literal(node.compute());
    if (node instanceof D.FlatCache) return this.exact((node as Node).wrapped, flatten(scope));
    if (node instanceof D.Interpolated && isCorner(scope)) return this.exact((node as Node).wrapped, scope);

    const varies = this.variesWithY(node);
    if (!varies || isFlat(scope)) {
      // Constant along the column: computed once in the setup code. At corners, flat scopes share their coordinates.
      const key = `flat ${this.id(node)} ${isCorner(scope) ? (varies ? 'corner0' : 'corner') : scope}`;
      let name = this.memo.get(key);
      if (!name) {
        const code = this.expression(node, scope);
        // Corner code all goes to one list, since corners always lie on the 4-block grid of flat_cache.
        const list = isCorner(scope) ? 'cornerFlat' : scope;
        // Separate nodes often compute the same thing, such as the continents in several parts of the router.
        const codeKey = `code ${list} ${code}`;
        name = this.memo.get(codeKey);
        if (!name) {
          name = isCorner(scope) ? `C[${this.flatCount++}]` : `B[${this.blockFlatCount++}]`;
          this.memo.set(codeKey, name);
          this.setupCode[list].push(`${name}=${code};`);
        }
        this.memo.set(key, name);
      }
      return name;
    }

    if ((this.uses.get(node) ?? 0) > 1 && !(node instanceof D.Interpolated) && !(node instanceof D.YClampedGradient)) {
      const key = `shared ${this.id(node)} ${scope}`;
      let name = this.memo.get(key);
      if (!name) {
        const code = this.expression(node, scope);
        const value = this.local('v');
        const stamp = this.local('s', '-1');
        name = `f${(this.names += 1)}()`;
        this.memo.set(key, name);
        this.declarations.push(`function ${name}{if(${stamp}===T)return ${value};${stamp}=T;return ${value}=${code};}`);
      }
      return name;
    }
    return this.expression(node, scope);
  }

  private expression(node: Node, scope: Scope): string {
    const [x, z] = isCorner(scope) ? ['X', 'Z'] : ['x', 'z'];
    const y = isFlat(scope) ? '0' : isCorner(scope) ? 'Y' : 'y';
    const of = (child: Node) => this.exact(child, scope);

    if (node instanceof D.Interpolated) {
      let k = this.inners.indexOf(node);
      if (k < 0) k = this.inners.push(node) - 1;
      return `I(${k})`;
    }
    if (node instanceof D.OldBlendedNoise) {
      const { blendedNoise } = node as Node;
      if (!blendedNoise) return '0';
      const noise = this.blended(blendedNoise);
      return scope === 'corner' && this.remembersRows ? this.blendedAtCorner(noise) : `${noise}.sample(${x},${y},${z})`;
    }
    if (node instanceof D.ShiftedNoise) {
      if (!node.noise) return '0';
      const shiftY = this.unwrap(node.shiftY);
      if ((node.yScale === 0 || isFlat(scope)) && shiftY instanceof D.Constant && shiftY.compute() === 0) {
        return `${this.noise(node.noise)}.flat(${x}*${node.xzScale}+${of(node.shiftX)},${z}*${node.xzScale}+${of(node.shiftZ)})`;
      }
      return `${this.noise(node.noise)}.sample(${x}*${node.xzScale}+${of(node.shiftX)},${y}*${node.yScale}+${of(node.shiftY)},${z}*${node.xzScale}+${of(node.shiftZ)})`;
    }
    if (node instanceof D.Noise) {
      if (!node.noise) return '0';
      if (node.yScale === 0 || isFlat(scope)) {
        return `${this.noise(node.noise)}.flat(${x}*${node.xzScale},${z}*${node.xzScale})`;
      }
      return `${this.noise(node.noise)}.sample(${x}*${node.xzScale},${y}*${node.yScale},${z}*${node.xzScale})`;
    }
    if (node instanceof D.ShiftNoise) {
      const { offsetNoise } = node as Node;
      if (!offsetNoise) return '0';
      if (node instanceof D.ShiftA) return `(${this.noise(offsetNoise)}.flat(${x}*0.25,${z}*0.25)*4)`;
      const args = node instanceof D.ShiftB
        ? `${z}*0.25,${x}*0.25,0`
        : `${x}*0.25,${y}*0.25,${z}*0.25`;
      return `(${this.noise(offsetNoise)}.sample(${args})*4)`;
    }
    if (node instanceof D.WeirdScaledSampler) {
      const raw = node as Node;
      if (!raw.noise) return '0';
      const mapper = raw.rarityValueMapper === 'type_2' ? 'weird2' : 'weird1';
      return `R.${mapper}(${this.noise(raw.noise)},${of(raw.input)},${x},${y},${z})`;
    }
    if (node instanceof D.EndIslands) return `R.endIslands(${this.helper((node as Node).islandNoise)},${x},${z})`;
    if (node instanceof D.YClampedGradient) {
      return `R.gradient(${y},${node.fromY},${node.toY},${node.fromValue},${node.toValue})`;
    }
    if (node instanceof D.Clamp) {
      const raw = node as Node;
      return `Math.min(${raw.max},Math.max(${raw.min},${of(raw.input)}))`;
    }
    if (node instanceof D.Mapped) {
      const input = of((node as Node).input);
      switch (node.type) {
        case 'abs': return `Math.abs(${input})`;
        case 'squeeze': return `R.squeeze(${input})`;
        case 'invert': return `(1/${input})`;
      }
      const t = this.local('t');
      switch (node.type) {
        case 'square': return `((${t}=${input})*${t})`;
        case 'cube': return `((${t}=${input})*${t}*${t})`;
        case 'half_negative': return `((${t}=${input})>0?${t}:${t}*0.5)`;
        default: return `((${t}=${input})>0?${t}:${t}*0.25)`;
      }
    }
    if (node instanceof D.RangeChoice) {
      const t = this.local('t');
      const input = of(node.input);
      // A chain of choices by the same input needs that only once.
      const choose = (choice: Node, value: string): string => {
        const rest = this.unwrap(choice.whenOutOfRange);
        const isChain = rest instanceof D.RangeChoice && of((rest as Node).input) === input;
        return `(${value}>=${choice.minInclusive}&&${t}<${choice.maxExclusive}?${of(choice.whenInRange)}:${isChain ? choose(rest, t) : of(rest)})`;
      };
      return choose(node, `(${t}=${input})`);
    }
    if (node instanceof D.Ap2) {
      const a = of(node.argument1);
      const b = of(node.argument2);
      if (node.type === 'add') return `(${a}+${b})`;
      if (node.type === 'mul') {
        if (this.unwrap(node.argument1) instanceof D.Constant) return `(${a}*${b})`;
        const t = this.local('t');
        return `((${t}=${a})===0?0:${t}*${b})`;
      }
      const t = this.local('t');
      const limit = node.type === 'min' ? node.argument2.minValue() : node.argument2.maxValue();
      const call = `Math.${node.type}(${t},${b})`;
      return Number.isFinite(limit)
        ? `((${t}=${a})${node.type === 'min' ? '<' : '>'}${literal(limit)}?${t}:${call})`
        : `(${t}=${a},${call})`;
    }
    if (node instanceof D.Spline) return this.spline((node as Node).spline, scope);
    return `R.generic(${this.helper(node)},${x},${y},${z})`;
  }

  private blended(noise: Node): string {
    let index = this.noises.get(noise);
    if (index === undefined) {
      index = this.helpers.push(new FastBlendedNoise(noise)) - 1;
      this.noises.set(noise, index);
    }
    return `H[${index}]`;
  }

  /** Blended noise is the most expensive part, so corners remember it per row. */
  private blendedAtCorner(noise: string): string {
    const key = `blended ${noise}`;
    let name = this.memo.get(key);
    if (!name) {
      name = `b${(this.names += 1)}()`;
      this.memo.set(key, name);
      const start = this.blendedCount * this.rows;
      this.blendedCount += 1;
      this.declarations.push(
        `function ${name}{let v=BL[${start}+ROW];if(v!==v)BL[${start}+ROW]=v=${noise}.sample(X,Y,Z);return v;}`,
      );
    }
    return name;
  }

  private spline(spline: Node, scope: Scope): string {
    if (spline.coordinate === undefined) return literal(spline.compute());
    const { locations, values, derivatives } = spline as { locations: number[]; values: Node[]; derivatives: number[] };
    const value = values.map(inner => this.spline(inner, scope));
    const last = locations.length - 1;
    const code = [`const c=${this.exact(spline.coordinate, scope)};`];
    code.push(`if(c<${locations[0]})return R.extend(c,${locations[0]},${value[0]},${derivatives[0]});`);
    for (let i = 0; i < last; i += 1) {
      code.push(
        `if(c<${locations[i + 1]})return R.segment(c,${locations[i]},${locations[i + 1]},${derivatives[i]},${derivatives[i + 1]},${value[i]},${value[i + 1]});`,
      );
    }
    code.push(`return R.extend(c,${locations[last]},${value[last]},${derivatives[last]});`);
    const body = code.join('');
    let name = this.memo.get(`spline ${body}`);
    if (!name) {
      name = `p${(this.names += 1)}()`;
      this.memo.set(`spline ${body}`, name);
      this.declarations.push(`function ${name}{${body}}`);
    }
    return name;
  }

  // ---- bounds -----------------------------------------------------------------------------------------------------

  /** Appends code computing an interval around the value of `raw`, and returns expressions for its ends. */
  private bounds(raw: Node, scope: Scope, code: string[], memo: Map<string, Bounds>, tight: boolean): Bounds {
    const node = this.unwrap(raw);
    if (node instanceof D.Constant) {
      const value = literal(node.compute());
      return [value, value];
    }
    const key = `${this.id(node)} ${scope}`;
    let result = memo.get(key);
    if (!result) {
      result = this.computeBounds(node, scope, code, memo, tight);
      memo.set(key, result);
    }
    return result;
  }

  private computeBounds(node: Node, scope: Scope, code: string[], memo: Map<string, Bounds>, tight: boolean): Bounds {
    const of = (child: Node, inScope = scope) => this.bounds(child, inScope, code, memo, tight);
    const variable = (expression: string) => {
      const name = `n${(this.names += 1)}`;
      code.push(`const ${name}=${expression};`);
      return name;
    };
    const symmetric = (max: number): Bounds => [literal(-max), literal(max)];

    // Corner columns know their flat values exactly. The outer bound covers a whole cell, so it does not.
    if (isCorner(scope) && (isFlat(scope) || !this.variesWithY(node))) {
      const value = this.exact(node, scope);
      return [value, value];
    }
    if (node instanceof D.FlatCache) return of((node as Node).wrapped, flatten(scope));
    if (node instanceof D.Interpolated) {
      if (isCorner(scope)) return of((node as Node).wrapped);
      const k = this.inners.indexOf(node);
      return [`lo[${k}]`, `hi[${k}]`];
    }
    if (node instanceof D.OldBlendedNoise) {
      if (!tight || scope !== 'corner') return symmetric(BLENDED_NOISE_MAX);
      const value = variable(this.exact(node, scope));
      return [value, value];
    }
    if (node instanceof D.Noise) return symmetric(node.noise?.maxValue ?? 0);
    if (node instanceof D.ShiftNoise) return symmetric(((node as Node).offsetNoise?.maxValue ?? 0) * 4);
    if (node instanceof D.WeirdScaledSampler) {
      const { noise, rarityValueMapper } = node as Node;
      return ['0', String((noise?.maxValue ?? 0) * (rarityValueMapper === 'type_2' ? 3 : 2))];
    }
    if (node instanceof D.EndIslands) return ['(-0.84375)', '0.5625'];
    if (node instanceof D.YClampedGradient) {
      const at = (y: string) => `R.gradient(${y},${node.fromY},${node.toY},${node.fromValue},${node.toValue})`;
      if (isFlat(scope)) {
        const value = variable(at('0'));
        return [value, value];
      }
      const [a, b] = [variable(at('Y0')), variable(at('Y1'))];
      return node.fromValue <= node.toValue ? [a, b] : [b, a];
    }
    if (node instanceof D.Clamp) {
      const { min, max, input } = node as Node;
      const clamp = (value: string) => variable(`Math.min(${max},Math.max(${min},${value}))`);
      const [low, high] = of(input);
      return [clamp(low), clamp(high)];
    }
    if (node instanceof D.Mapped) {
      const [low, high] = of((node as Node).input);
      switch (node.type) {
        case 'invert': return ['-Infinity', 'Infinity'];
        case 'abs':
        case 'square': {
          const a = variable(`Math.max(0,${low},-(${high}))`);
          const b = variable(`Math.max(${high},-(${low}))`);
          return node.type === 'abs' ? [a, b] : [variable(`${a}*${a}`), variable(`${b}*${b}`)];
        }
        default: {
          // All others are increasing.
          const map = (v: string) => {
            switch (node.type) {
              case 'cube': return variable(`${v}*${v}*${v}`);
              case 'half_negative': return variable(`${v}>0?${v}:${v}*0.5`);
              case 'quarter_negative': return variable(`${v}>0?${v}:${v}*0.25`);
              default: return variable(`R.squeeze(${v})`);
            }
          };
          return low === high ? (value => [value, value] as Bounds)(map(low)) : [map(low), map(high)];
        }
      }
    }
    if (node instanceof D.Ap2) {
      const [a, b] = of(node.argument1);
      const [c, d] = of(node.argument2);
      switch (node.type) {
        case 'add': return [variable(`${a}+${c}`), variable(`${b}+${d}`)];
        case 'mul': {
          const products = [`${a}*${c}`, `${a}*${d}`, `${b}*${c}`, `${b}*${d}`].map(variable).join(',');
          return [variable(`Math.min(${products})`), variable(`Math.max(${products})`)];
        }
        default: return [variable(`Math.${node.type}(${a},${c})`), variable(`Math.${node.type}(${b},${d})`)];
      }
    }
    if (node instanceof D.RangeChoice) {
      const [low, high] = of(node.input);
      const [inLow, inHigh] = of(node.whenInRange);
      const [outLow, outHigh] = of(node.whenOutOfRange);
      const inside = variable(`${low}>=${node.minInclusive}&&${high}<${node.maxExclusive}`);
      const outside = variable(`${high}<${node.minInclusive}||${low}>=${node.maxExclusive}`);
      return [
        variable(`${inside}?${inLow}:${outside}?${outLow}:Math.min(${inLow},${outLow})`),
        variable(`${inside}?${inHigh}:${outside}?${outHigh}:Math.max(${inHigh},${outHigh})`),
      ];
    }
    if (node instanceof D.Spline) {
      const { spline } = node as Node;
      if (spline.coordinate === undefined) {
        const value = literal(spline.compute());
        return [value, value];
      }
      code.push(`${this.splineBounds(spline, scope, tight)};`);
      return [variable('SL'), variable('SH')];
    }
    return ['-Infinity', 'Infinity'];
  }

  /** A call that leaves the bounds of a spline in `SL` and `SH`. Parts out of reach are not evaluated. */
  private splineBounds(spline: Node, scope: Scope, tight: boolean): string {
    const { locations, values, derivatives } = spline as { locations: number[]; values: Node[]; derivatives: number[] };
    const key = `spline bounds ${this.id(spline)} ${scope} ${tight}`;
    const known = this.memo.get(key);
    if (known) return known;
    const last = locations.length - 1;
    const body: string[] = [];
    const [from, to] = this.bounds(spline.coordinate, scope, body, new Map(), tight);
    // A NaN in between would go unnoticed.
    body.push(`const c0=${from},c1=${to};if(!(c0<=c1)){SL=-Infinity;SH=Infinity;return;}let low=Infinity,high=-Infinity,${
      values.map((_, i) => `l${i}=0,h${i}=0`).join(',')};`);
    const reach = (i: number) => {
      const conditions = [];
      if (i > 0) conditions.push(`c1>=${locations[i - 1]}`);
      if (i < last) conditions.push(`c0<${locations[i + 1]}`);
      return conditions.join('&&') || 'true';
    };
    values.forEach((value, i) => {
      if (value.coordinate === undefined) body.push(`l${i}=h${i}=${literal(value.compute())};`);
      else body.push(`if(${reach(i)}){${this.splineBounds(value, scope, tight)};l${i}=SL;h${i}=SH;}`);
    });
    const add = (condition: string, call: (value: string, isHigh: boolean) => string) => {
      body.push(`if(${condition}){low=Math.min(low,${call('l', false)});high=Math.max(high,${call('h', true)});}`);
    };
    add(`c0<${locations[0]}`, (v, isHigh) =>
      `R.extendBound(c0,Math.min(c1,${locations[0]}),${locations[0]},${v}0,${derivatives[0]},${isHigh})`);
    for (let i = 0; i < last; i += 1) {
      add(`c1>=${locations[i]}&&c0<${locations[i + 1]}`, (v, isHigh) =>
        `R.segmentBound(c0,c1,${locations[i]},${locations[i + 1]},${derivatives[i]},${derivatives[i + 1]},${v}${i},${v}${i + 1},${isHigh})`);
    }
    add(`c1>=${locations[last]}`, (v, isHigh) =>
      `R.extendBound(Math.max(c0,${locations[last]}),c1,${locations[last]},${v}${last},${derivatives[last]},${isHigh})`);
    const name = `q${(this.names += 1)}`;
    const [knownLow, knownHigh, stamp] = [this.local('v'), this.local('v'), this.local('s', '-1')];
    this.declarations.push(
      `function ${name}(){if(${stamp}===U){SL=${knownLow};SH=${knownHigh};return;}${body.join('')}${stamp}=U;SL=${knownLow}=low;SH=${knownHigh}=high;}`,
    );
    this.memo.set(key, `${name}()`);
    return `${name}()`;
  }
}

/** `interpolate(k)` must return inner function `k` interpolated to the block passed to `outer`. */
export function compileDensity(
  root: DensityFunction,
  grid: { rows: number; firstRow: number; cellHeight: number },
  interpolate: (k: number) => number,
  extras: DensityFunction[] = [],
): CompiledDensity {
  const compiler = new Compiler(grid.rows, grid.firstRow, grid.cellHeight);
  compiler.interpolate = interpolate;
  return compiler.compile(root, [], extras);
}

/** Compiles functions to be evaluated on their own, as the "inner" functions of the result. */
export function compileAtCorners(
  functions: DensityFunction[],
  grid: { rows: number; firstRow: number; cellHeight: number },
): CompiledDensity {
  return new Compiler(grid.rows, grid.firstRow, grid.cellHeight).compile(new DensityFunction.Constant(0), functions);
}
