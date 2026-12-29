/**
 * Translates the JavaScript made by `compileDensity` into WebAssembly, together with the hand-written code in `kernel`.
 *
 * Everything is a 64-bit float, just like in JavaScript, except names ending in `$i` (32-bit integers and addresses)
 * and `$v` (two floats at once), and what `TYPES` lists. Anything unknown throws, and the JavaScript is used instead.
 */
import { parse, type Expression, type FunctionCode, type Program, type Statement } from './parse.ts';

const I = 0x7f;
const F = 0x7c;
const V = 0x7b;
type Type = typeof I | typeof F | typeof V;

/** Names in the generated code that are not floats. Arrays are addresses. */
const TYPES: Record<string, Type> = {
  C: I, BL: I, B: I, lo: I, hi: I, l: I, h: I, k: I, row: I, from: I, to: I, ROW: I, T: I, U: I,
};

interface Signature {
  parameters: Type[];
  result: Type | null;
}

const INTEGER: Record<string, number> = {
  '+': 0x6a, '-': 0x6b, '*': 0x6c, '<': 0x48, '>': 0x4a, '<=': 0x4c, '>=': 0x4e, '===': 0x46, '!==': 0x47,
  '&': 0x71, '|': 0x72, '<<': 0x74, '>>': 0x75, '>>>': 0x76,
};
const FLOAT: Record<string, number> = {
  '+': 0xa0, '-': 0xa1, '*': 0xa2, '/': 0xa3, '<': 0x63, '>': 0x64, '<=': 0x65, '>=': 0x66, '===': 0x61, '!==': 0x62,
};
const BITS = new Set(['&', '|', '<<', '>>', '>>>']);
const COMPARISONS = new Set(['<', '>', '<=', '>=', '===', '!==']);
const MATH: Record<string, number[]> = { floor: [0x9c], abs: [0x99], fround: [0xb6, 0xbb] };

/** Reading and writing memory: code, alignment and type. */
const LOADS: Record<string, [number, number, Type]> = { loadF: [0x2b, 3, F], load8$i: [0x2d, 0, I], load32$i: [0x28, 2, I] };
const STORES: Record<string, [number, number, Type]> = { storeF: [0x39, 3, F], store8: [0x3a, 0, I], store32: [0x36, 2, I] };
/** Calculating with two floats at once. */
const VECTORS: Record<string, [code: number, parameters: Type[], result: Type]> = {
  vsplat: [0x14, [F], V], vadd: [0xf0, [V, V], V], vsub: [0xf1, [V, V], V], vmul: [0xf2, [V, V], V], vfloor: [0x75, [V], V],
};

/** Appends without spreading, which would fail for long lists. */
function join(parts: number[][]): number[] {
  const result: number[] = [];
  for (const part of parts) for (const byte of part) result.push(byte);
  return result;
}

function unsigned(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  do {
    const byte = rest & 127;
    rest >>>= 7;
    bytes.push(rest ? byte | 128 : byte);
  } while (rest);
  return bytes;
}

function signed(value: number): number[] {
  const bytes: number[] = [];
  let rest = value | 0;
  for (;;) {
    const byte = rest & 127;
    rest >>= 7;
    if ((rest === 0 && !(byte & 64)) || (rest === -1 && byte & 64)) return [...bytes, byte];
    bytes.push(byte | 128);
  }
}

const float = (value: number) => [0x44, ...new Uint8Array(new Float64Array([value]).buffer)];
const integer = (value: number) => [0x41, ...signed(value)];
const text = (value: string) => [...unsigned(value.length), ...new TextEncoder().encode(value)];
const list = (items: number[][]) => [...unsigned(items.length), ...join(items)];
const section = (id: number, content: number[]) => join([[id], unsigned(content.length), content]);

const isWhole = (node: Expression) => node.type === 'number' && Number.isInteger(node.value);
/** The type a name stands for, if it says so. `s1`, `s2`… hold values of the counters T and U. */
const typeOfName = (name: string, isGenerated: boolean): Type | null =>
  name.endsWith('$i') ? I : name.endsWith('$v') ? V : isGenerated ? TYPES[name] ?? (/^s\d+$/.test(name) ? I : null) : null;

function returnsValue(node: Statement): boolean {
  switch (node.type) {
    case 'return': return node.value !== null;
    case 'block': return node.body.some(returnsValue);
    case 'if': return returnsValue(node.yes) || (node.no !== null && returnsValue(node.no));
    case 'loop': return returnsValue(node.body);
    case 'switch': return true;
    default: return false;
  }
}

export interface TranslationOptions {
  /** The code made by `compileDensity`. Its methods get names beginning with `G_`. */
  source: string;
  kernel: Program;
  /** For each `H[i]` which functions of the kernel it has (`normal_…`), and what identifies it there. */
  helpers: { kind: string; address: number }[];
  /** Names with a fixed value. */
  constants: Record<string, number>;
  /** Functions written in JavaScript, taking an integer and then floats. */
  imports: { name: string; floats: number }[];
  exports: string[];
}

export function translate({ source, kernel, helpers, constants, imports, exports }: TranslationOptions): Uint8Array<ArrayBuffer> {
  const generated = parse(source);
  const globals = new Map<string, { index: number; type: Type; value: number }>();
  const variablesOf = ({ variables }: Program, isGenerated: boolean) => variables.map(variable => ({ ...variable, isGenerated }));
  for (const { name, value, isGenerated } of [...variablesOf(kernel, false), ...variablesOf(generated, true)]) {
    if (name in constants) continue;
    if (globals.has(name)) throw new Error(`${name} exists twice`);
    const start = value?.type === 'number' ? value.value : value?.type === 'name' && value.name === 'NaN' ? NaN
      : value?.type === 'name' && value.name === 'Infinity' ? Infinity : null;
    if (value && start === null) throw new Error(`Unknown start of ${name}`);
    globals.set(name, { index: globals.size, type: typeOfName(name, isGenerated) ?? F, value: start ?? 0 });
  }

  const signatures = new Map<string, Signature & { index: number }>();
  for (const { name, floats } of imports) {
    signatures.set(name, { index: signatures.size, parameters: [I, ...Array<Type>(floats).fill(F)], result: F });
  }
  const functions = [
    ...kernel.functions.map(item => ({ ...item, isGenerated: false })),
    ...generated.functions.map(item => ({ ...item, isGenerated: true })),
    // Which corner is current is the kernel's business.
    ...generated.methods.filter(({ name }) => name !== 'select').map(method => ({ ...method, name: `G_${method.name}`, isGenerated: true })),
  ];
  for (const { name, parameters, body, isGenerated } of functions) {
    if (signatures.has(name)) throw new Error(`${name} exists twice`);
    signatures.set(name, {
      index: signatures.size,
      parameters: parameters.map(parameter => typeOfName(parameter, isGenerated) ?? F),
      result: returnsValue(body) ? typeOfName(name, isGenerated) ?? F : null,
    });
  }

  const context: Context = { globals, signatures, helpers, constants };
  const code = functions.map(item => new FunctionTranslator(item, context).run());

  const types: number[][] = [];
  const typeIndex = new Map<string, number>();
  const typeOf = ({ parameters, result }: Signature): number[] => {
    const bytes = [0x60, ...list(parameters.map(type => [type])), ...list(result ? [[result]] : [])];
    const key = bytes.join();
    if (!typeIndex.has(key)) typeIndex.set(key, types.push(bytes) - 1);
    return unsigned(typeIndex.get(key)!);
  };
  const signature = (name: string) => {
    const found = signatures.get(name);
    if (!found) throw new Error(`There is no ${name}`);
    return found;
  };
  const imported = [
    [...text('env'), ...text('memory'), 2, 0, 1],
    ...imports.map(({ name }) => [...text('env'), ...text(name), 0, ...typeOf(signature(name))]),
  ];
  const declared = functions.map(({ name }) => typeOf(signature(name)));
  const exported = exports.map(name => [...text(name), 0, ...unsigned(signature(name).index)]);
  const variables = [...globals.values()].map(({ type, value }) => [type, 1, ...(type === I ? integer(value) : float(value)), 0x0b]);
  return new Uint8Array(join([
    [0, 97, 115, 109, 1, 0, 0, 0],
    section(1, list(types)),
    section(2, list(imported)),
    section(3, list(declared)),
    section(6, list(variables)),
    section(7, list(exported)),
    section(10, list(code)),
  ]));
}

interface Context {
  globals: Map<string, { index: number; type: Type; value: number }>;
  signatures: Map<string, Signature & { index: number }>;
  helpers: { kind: string; address: number }[];
  constants: Record<string, number>;
}

class FunctionTranslator {
  private readonly code: FunctionCode;
  private readonly isGenerated: boolean;
  private readonly context: Context;
  private readonly signature: Signature;
  private readonly locals = new Map<string, { index: number; type: Type }>();
  private readonly added: Type[] = [];
  /** How many blocks are open, and which of them `break` and `continue` leave. */
  private depth = 0;
  private readonly loops: { end: number; next: number }[] = [];

  constructor(code: FunctionCode & { isGenerated: boolean }, context: Context) {
    this.code = code;
    this.isGenerated = code.isGenerated;
    this.context = context;
    this.signature = context.signatures.get(code.name)!;
    code.parameters.forEach((name, index) => this.locals.set(name, { index, type: this.signature.parameters[index] }));
  }

  run(): number[] {
    const { result } = this.signature;
    const body = this.statement(this.code.body);
    // Never reached, but every path has to end with a value.
    const end = result === null ? [] : result === F ? float(0) : result === I ? integer(0) : [0x00];
    const all = join([list(this.added.map(type => [1, type])), body, end, [0x0b]]);
    return join([unsigned(all.length), all]);
  }

  private fail(what: string): never {
    throw new Error(`Cannot translate ${what} in ${this.code.name}`);
  }

  private local(name: string, type: Type) {
    let local = this.locals.get(name);
    if (!local) {
      local = { index: this.signature.parameters.length + this.added.push(type) - 1, type };
      this.locals.set(name, local);
    }
    return local;
  }

  private read(name: string): number[] {
    const local = this.locals.get(name);
    if (local) return [0x20, ...unsigned(local.index)];
    if (name in this.context.constants) return integer(this.context.constants[name]);
    return [0x23, ...unsigned(this.variable(name).index)];
  }

  private write(name: string): number[] {
    const local = this.locals.get(name);
    return local ? [0x21, ...unsigned(local.index)] : [0x24, ...unsigned(this.variable(name).index)];
  }

  private variable(name: string) {
    return this.context.globals.get(name) ?? this.fail(name);
  }

  // ---- types ------------------------------------------------------------------------------------------------------

  /** Whether both sides are integers, at least one of them for certain. */
  private areIntegers(left: Expression, right: Expression): boolean {
    const a = this.typeOf(left) === I;
    const b = this.typeOf(right) === I;
    return (a && b) || (a && isWhole(right)) || (b && isWhole(left));
  }

  private typeOf(node: Expression): Type {
    switch (node.type) {
      case 'number': return F;
      case 'boolean': case 'logical': return I;
      case 'name':
        if (node.name === 'Infinity' || node.name === 'NaN') return F;
        if (this.locals.has(node.name)) return this.locals.get(node.name)!.type;
        return node.name in this.context.constants ? I : this.variable(node.name).type;
      case 'unary': return node.operator === '!' ? I : this.typeOf(node.value);
      case 'binary':
        if (BITS.has(node.operator) || COMPARISONS.has(node.operator)) return I;
        return node.operator !== '/' && this.areIntegers(node.left, node.right) ? I : F;
      case 'choice':
        if (this.typeOf(node.yes) === V) return V;
        return this.areIntegers(node.yes, node.no) ? I : F;
      case 'assign': return node.target.type === 'name' ? this.typeOf(node.target) : F;
      case 'item': return node.object === 'H' ? I : F;
      case 'call': {
        const name = this.nameOf(node);
        if (name.startsWith('Math.') || name === 'vlane0' || name === 'vlane1') return F;
        if (name === 'vpair' || name === 'vload2') return V;
        return LOADS[name]?.[2] ?? VECTORS[name]?.[2] ?? this.context.signatures.get(name)?.result ?? this.fail(name);
      }
    }
  }

  /** `Math.…`, or the name of the function that is called in the end. */
  private nameOf({ object, name }: Extract<Expression, { type: 'call' }>): string {
    if (object === null) return name === 'I' ? 'interpolate' : name;
    if (object.type === 'name') return object.name === 'R' ? `R_${name}` : `${object.name}.${name}`;
    return `${this.helper(object).kind}_${name}`;
  }

  private helper(node: Expression) {
    if (node.type !== 'item' || node.object !== 'H' || node.index.type !== 'number') return this.fail('a helper');
    return this.context.helpers[node.index.value];
  }

  // ---- expressions ------------------------------------------------------------------------------------------------

  /** Code that leaves the value as `type`. */
  private value(node: Expression, type: Type): number[] {
    const [code, found] = this.raw(node, type);
    if (found === type) return code;
    if (found === I && type === F) return [...code, 0xb7];
    if (found === F && type === I) return [...code, 0xfc, 2];
    return this.fail('a mix of types');
  }

  /** `wanted` only decides how to write whole numbers. */
  private raw(node: Expression, wanted: Type): [code: number[], type: Type] {
    switch (node.type) {
      case 'number':
        return wanted === I && isWhole(node) ? [integer(node.value), I] : [float(node.value), F];
      case 'boolean': return [integer(Number(node.value)), I];
      case 'name':
        if (node.name === 'Infinity') return [float(Infinity), F];
        if (node.name === 'NaN') return [float(NaN), F];
        return [this.read(node.name), this.typeOf(node)];
      case 'unary':
        if (node.operator === '!') return [[...this.value(node.value, I), 0x45], I];
        if (this.typeOf(node.value) === I) return [[...integer(0), ...this.value(node.value, I), 0x6b], I];
        return [[...this.value(node.value, F), 0x9a], F];
      case 'logical': {
        const [left, right] = [this.value(node.left, I), this.value(node.right, I)];
        const [yes, no] = node.operator === '&&' ? [right, integer(0)] : [integer(1), right];
        return [join([left, [0x04, I], yes, [0x05], no, [0x0b]]), I];
      }
      case 'binary': {
        const { operator, left, right } = node;
        const isInteger = BITS.has(operator) || (operator !== '/' && this.areIntegers(left, right));
        const type = isInteger ? I : F;
        const code = join([this.value(left, type), this.value(right, type), [(isInteger ? INTEGER : FLOAT)[operator]]]);
        return [code, COMPARISONS.has(operator) ? I : type];
      }
      case 'choice': {
        const type = wanted === I && isWhole(node.yes) && isWhole(node.no) ? I : this.typeOf(node);
        return [join([this.value(node.test, I), [0x04, type], this.value(node.yes, type), [0x05], this.value(node.no, type), [0x0b]]), type];
      }
      case 'assign': {
        if (node.target.type === 'name') return [[...this.effect(node), ...this.read(node.target.name)], this.typeOf(node.target)];
        const kept = this.local('$kept', F);
        const [address, offset] = this.address(node.target);
        const keep = [0x22, ...unsigned(kept.index), 0x39, 3, ...unsigned(offset), 0x20, ...unsigned(kept.index)];
        return [join([address, this.value(node.value, F), keep]), F];
      }
      case 'item': {
        if (node.object === 'H') return [integer(this.helper(node).address), I];
        const [address, offset] = this.address(node);
        return [[...address, 0x2b, 3, ...unsigned(offset)], F];
      }
      case 'call': {
        const [code, type] = this.call(node);
        return type === null ? this.fail('nothing as a value') : [code, type];
      }
    }
  }

  /** Where an item of an array of floats lies: the address and what to add to it. */
  private address(node: Expression): [code: number[], offset: number] {
    if (node.type !== 'item') return this.fail('an assignment');
    const base = this.read(node.object);
    if (node.index.type === 'number') return [base, node.index.value * 8];
    return [join([base, this.value(node.index, I), integer(3), [0x74, 0x6a]]), 0];
  }

  /** An address given as a sum. */
  private place(node: Expression): [code: number[], offset: number] {
    if (node.type === 'binary' && node.operator === '+' && node.right.type === 'number') {
      return [this.value(node.left, I), node.right.value];
    }
    return [this.value(node, I), 0];
  }

  private call(node: Extract<Expression, { type: 'call' }>): [code: number[], type: Type | null] {
    const name = this.nameOf(node);
    const { values } = node;
    if (name === 'Math.min' || name === 'Math.max') {
      const code = this.value(values[0], F);
      const parts = values.slice(1).map(value => [...this.value(value, F), name === 'Math.min' ? 0xa4 : 0xa5]);
      return [join([code, ...parts]), F];
    }
    if (name.startsWith('Math.')) {
      return [[...this.value(values[0], F), ...(MATH[name.slice(5)] ?? this.fail(name))], F];
    }
    if (LOADS[name]) {
      const [code, align, type] = LOADS[name];
      const [address, offset] = this.place(values[0]);
      return [[...address, code, align, ...unsigned(offset)], type];
    }
    if (STORES[name]) {
      const [code, align, type] = STORES[name];
      const [address, offset] = this.place(values[0]);
      return [[...address, ...this.value(values[1], type), code, align, ...unsigned(offset)], null];
    }
    switch (name) {
      case 'fill': return [join([...values.map(value => this.value(value, I)), [0xfc, 11, 0]]), null];
      case 'vlane0': return [[...this.value(values[0], V), 0xfd, 0x21, 0], F];
      case 'vlane1': return [[...this.value(values[0], V), 0xfd, 0x21, 1], F];
      case 'vpair': return [[...this.value(values[0], F), 0xfd, 0x14, ...this.value(values[1], F), 0xfd, 0x22, 1], V];
      case 'vload2': {
        const [first, firstOffset] = this.place(values[0]);
        const [second, secondOffset] = this.place(values[1]);
        return [[...second, ...first, 0xfd, 0x0a, 3, ...unsigned(firstOffset), 0xfd, 0x57, 3, ...unsigned(secondOffset), 1], V];
      }
    }
    if (VECTORS[name]) {
      const [code, parameters, result] = VECTORS[name];
      return [join([...values.map((value, i) => this.value(value, parameters[i])), [0xfd, ...unsigned(code)]]), result];
    }
    const signature = this.context.signatures.get(name) ?? this.fail(name);
    // A helper is passed on as the first value.
    const all = node.object?.type === 'item' ? [node.object, ...values] : values;
    if (all.length !== signature.parameters.length) this.fail(`${all.length} values for ${name}`);
    return [join([...all.map((value, i) => this.value(value, signature.parameters[i])), [0x10, ...unsigned(signature.index)]]), signature.result];
  }

  /** Runs an expression without leaving a value. */
  private effect(node: Expression): number[] {
    if (node.type !== 'assign') {
      if (node.type !== 'call') return this.fail('a value without use');
      const [code, type] = this.call(node);
      return type === null ? code : [...code, 0x1a];
    }
    const { target } = node;
    const value: Expression = node.operator === '=' ? node.value
      : { type: 'binary', operator: node.operator.slice(0, -1), left: target, right: node.value };
    if (target.type === 'name') return [...this.value(value, this.typeOf(target)), ...this.write(target.name)];
    const [address, offset] = this.address(target);
    return [...address, ...this.value(value, F), 0x39, 3, ...unsigned(offset)];
  }

  // ---- statements -------------------------------------------------------------------------------------------------

  /** Code within one more block. */
  private nested(code: () => number[]): number[] {
    this.depth += 1;
    const result = code();
    this.depth -= 1;
    return result;
  }

  private statement(node: Statement): number[] {
    switch (node.type) {
      case 'block': return join(node.body.map(item => this.statement(item)));
      case 'do': return this.effect(node.value);
      case 'declare': {
        const { name, value } = node;
        const { index, type } = this.local(name, typeOfName(name, this.isGenerated) ?? (value ? this.typeOf(value) : F));
        return value ? [...this.value(value, type), 0x21, ...unsigned(index)] : [];
      }
      case 'return': return node.value ? [...this.value(node.value, this.signature.result!), 0x0f] : [0x0f];
      case 'if': {
        const test = this.value(node.test, I);
        const yes = this.nested(() => this.statement(node.yes));
        const no = node.no ? [0x05, ...this.nested(() => this.statement(node.no!))] : [];
        return join([test, [0x04, 0x40], yes, no, [0x0b]]);
      }
      case 'loop': return this.loop(node);
      case 'switch':
        return join(node.cases.map(({ value, body }) => {
          const test: Expression = { type: 'binary', operator: '===', left: node.value, right: value };
          return this.statement({ type: 'if', test, yes: { type: 'block', body }, no: null });
        }));
      case 'break': return [0x0c, ...unsigned(this.depth - this.innerLoop().end)];
      case 'continue': return [0x0c, ...unsigned(this.depth - this.innerLoop().next)];
    }
  }

  private innerLoop() {
    return this.loops.at(-1) ?? this.fail('a jump outside of loops');
  }

  private loop({ start, test, next, body }: Extract<Statement, { type: 'loop' }>): number[] {
    const before = start ? this.statement(start) : [];
    return this.nested(() => {
      const end = this.depth;
      return this.nested(() => {
        const top = this.depth;
        const leave = test ? [...this.value(test, I), 0x45, 0x0d, ...unsigned(top - end)] : [];
        const inside = this.nested(() => {
          this.loops.push({ end, next: this.depth });
          const code = this.statement(body);
          this.loops.pop();
          return code;
        });
        const after = next ? this.effect(next) : [];
        return join([before, [0x02, 0x40, 0x03, 0x40], leave, [0x02, 0x40], inside, [0x0b], after, [0x0c, 0, 0x0b, 0x0b]]);
      });
    });
  }
}
