/**
 * Minecraft lays out the biomes of its overworld and nether in program code. To show them without bringing that data
 * along, this runs the methods in question, straight from Minecraft's own file: a tiny Java interpreter that knows
 * just the instructions they are made of, and refuses anything else.
 */
import type { Json } from '../worldgen/types.ts';

type Value = unknown;
type Fields = Record<string, Value>;

interface Method {
  name: string;
  descriptor: string;
  code: DataView | null;
}

interface Reference {
  owner: string;
  name: string;
  descriptor: string;
}

const decoder = new TextDecoder();

/** Reads what is needed of a .class file. */
class ClassFile {
  readonly name: string;
  readonly methods: Method[] = [];
  /** Texts and numbers as such, references to others as their numbers. */
  private readonly constants: (string | number | bigint | [number, number])[] = [];

  constructor(bytes: Uint8Array<ArrayBuffer>) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let at = 8;
    const u2 = () => view.getUint16((at += 2) - 2);
    const u4 = () => view.getUint32((at += 4) - 4);
    const count = u2();
    for (let i = 1; i < count; i += 1) {
      const tag = view.getUint8(at++);
      switch (tag) {
        case 1: {
          const length = u2();
          this.constants[i] = decoder.decode(bytes.subarray(at, at + length));
          at += length;
          break;
        }
        case 3: this.constants[i] = view.getInt32(at); at += 4; break;
        case 4: this.constants[i] = view.getFloat32(at); at += 4; break;
        case 5: this.constants[i++] = view.getBigInt64(at); at += 8; break;
        case 6: this.constants[i++] = view.getFloat64(at); at += 8; break;
        case 7: case 8: case 16: case 19: case 20: this.constants[i] = [u2(), 0]; break;
        case 9: case 10: case 11: case 12: case 17: case 18: this.constants[i] = [u2(), u2()]; break;
        case 15: at += 1; this.constants[i] = [u2(), 0]; break;
        default: throw new Error(`Unknown constant ${tag}`);
      }
    }
    at += 2;
    this.name = this.textBehind(u2());
    at += 2;
    const interfaces = u2();
    at += interfaces * 2;
    for (const list of [[], this.methods]) {
      for (let left = u2(); left > 0; left -= 1) {
        at += 2;
        const method: Method = { name: this.text(u2()), descriptor: this.text(u2()), code: null };
        for (let attributes = u2(); attributes > 0; attributes -= 1) {
          const name = this.text(u2());
          const length = u4();
          if (name === 'Code') method.code = new DataView(view.buffer, view.byteOffset + at + 8, view.getUint32(at + 4));
          at += length;
        }
        list.push(method);
      }
    }
  }

  /** A text or number that code loads. */
  constant(index: number): string | number {
    const value = this.constants[index];
    if (Array.isArray(value)) return this.text(value[0]);
    return typeof value === 'bigint' ? Number(value) : value;
  }

  reference(index: number): Reference {
    const [owner, signature] = this.pair(index);
    const [name, descriptor] = this.pair(signature);
    return { owner: this.textBehind(owner), name: this.text(name), descriptor: this.text(descriptor) };
  }

  private pair(index: number): [number, number] {
    const value = this.constants[index];
    if (!Array.isArray(value)) throw new Error('Unexpected constant');
    return value;
  }

  private text(index: number): string {
    const value = this.constants[index];
    if (typeof value !== 'string') throw new Error('Unexpected constant');
    return value;
  }

  private textBehind(index: number): string {
    return this.text(this.pair(index)[0]);
  }
}

/** Minecraft keeps climates as whole numbers. */
const quantize = (value: Value) => Math.trunc(Math.fround(Math.fround(value as number) * 10000));
const parametersOf = (descriptor: string) => descriptor.slice(1, descriptor.indexOf(')')).match(/\[*(?:L[^;]+;|[A-Z])/g) ?? [];

/** Ids of biomes by the fields that hold them, from the class that lists all: each is made from a text, then stored. */
function biomesByField(file: ClassFile): Fields {
  const code = file.methods.find(({ name }) => name === '<clinit>')!.code!;
  const biomes: Fields = {};
  let text: string | number = '';
  for (let p = 0; p < code.byteLength;) {
    const op = code.getUint8(p);
    if (op === 0x12) text = file.constant(code.getUint8(p + 1));
    else if (op === 0x13) text = file.constant(code.getUint16(p + 1));
    else if (op === 0xb3) biomes[file.reference(code.getUint16(p + 1)).name] = `minecraft:${text}`;
    else if (op !== 0xb8 && op !== 0xb1) throw new Error(`Unknown instruction ${op}`);
    p += op === 0x12 ? 2 : op === 0xb1 ? 1 : 3;
  }
  return biomes;
}

type Range = [min: number, max: number];

/** What Minecraft's and Java's own methods do, as far as they are used here. They are told apart by what they take, as their names differ by version. */
function callOther({ name, descriptor, owner }: Reference, target: Value, values: Value[]): Value {
  const parameters = parametersOf(descriptor).map(type => (type === 'F' ? 'F' : 'L')).join('');
  if (name === '<init>') {
    if (values.length === 1) (target as Fields).list = values[0];
    return undefined;
  }
  if (owner.startsWith('java/util/function/')) return (target as (value: Value) => Value)(values[0]);
  if (name === 'of') return values;
  switch (parameters) {
    case 'F': return [quantize(values[0]), quantize(values[0])];
    case 'FF': return [quantize(values[0]), quantize(values[1])];
    case 'LL': return [(values[0] as Range)[0], (values[1] as Range)[1]];
    case 'LLLLLLF': return [...(values.slice(0, 6) as Range[]).flat(), quantize(values[6])];
    case 'FFFFFFF': return [...values.slice(0, 6).flatMap(value => [quantize(value), quantize(value)]), quantize(values[6])];
    case '': if (descriptor === '()J') return (target as Range)[1];
  }
  throw new Error(`Unknown method ${owner}.${name}${descriptor}`);
}

const UNARY_TESTS: ((a: number) => boolean)[] = [a => a === 0, a => a !== 0, a => a < 0, a => a >= 0, a => a > 0, a => a <= 0];
const BINARY_TESTS: ((a: Value, b: Value) => boolean)[] = [
  (a, b) => a === b, (a, b) => a !== b, (a, b) => (a as number) < (b as number), (a, b) => (a as number) >= (b as number),
  (a, b) => (a as number) > (b as number), (a, b) => (a as number) <= (b as number), (a, b) => a === b, (a, b) => a !== b,
];

function run(file: ClassFile, biomes: Fields, method: Method, target: Value, values: Value[]): Value {
  const code = method.code!;
  const locals: Value[] = [target, ...values];
  const stack: Value[] = [];
  const pop = () => stack.pop();
  const number = () => stack.pop() as number;
  let p = 0;
  const jump = (isTaken: boolean) => { p += isTaken ? code.getInt16(p + 1) : 3; };
  for (let steps = 0; steps < 1e6; steps += 1) {
    const op = code.getUint8(p);
    const reference = () => file.reference(code.getUint16(p + 1));
    if (op === 0x00) p += 1;
    else if (op === 0x01) { stack.push(null); p += 1; }
    else if (op >= 0x02 && op <= 0x08) { stack.push(op - 3); p += 1; }
    else if (op === 0x09 || op === 0x0a) { stack.push(op - 9); p += 1; }
    else if (op >= 0x0b && op <= 0x0d) { stack.push(op - 11); p += 1; }
    else if (op === 0x10) { stack.push(code.getInt8(p + 1)); p += 2; }
    else if (op === 0x11) { stack.push(code.getInt16(p + 1)); p += 3; }
    else if (op === 0x12) { stack.push(file.constant(code.getUint8(p + 1))); p += 2; }
    else if (op === 0x13 || op === 0x14) { stack.push(file.constant(code.getUint16(p + 1))); p += 3; }
    else if (op >= 0x15 && op <= 0x19) { stack.push(locals[code.getUint8(p + 1)]); p += 2; }
    else if (op >= 0x1a && op <= 0x2d) { stack.push(locals[(op - 0x1a) % 4]); p += 1; }
    else if (op === 0x32) { const index = number(); stack.push((pop() as Value[])[index]); p += 1; }
    else if (op >= 0x36 && op <= 0x3a) { locals[code.getUint8(p + 1)] = pop(); p += 2; }
    else if (op >= 0x3b && op <= 0x4e) { locals[(op - 0x3b) % 4] = pop(); p += 1; }
    else if (op === 0x53) { const value = pop(); const index = number(); (pop() as Value[])[index] = value; p += 1; }
    else if (op === 0x57) { pop(); p += 1; }
    else if (op === 0x59) { stack.push(stack.at(-1)); p += 1; }
    else if (op === 0x60) { stack.push(number() + number()); p += 1; }
    else if (op === 0x64) { const b = number(); stack.push(number() - b); p += 1; }
    else if (op === 0x84) { const index = code.getUint8(p + 1); locals[index] = (locals[index] as number) + code.getInt8(p + 2); p += 3; }
    else if (op === 0x94) { const b = number(); stack.push(Math.sign(number() - b)); p += 1; }
    else if (op >= 0x99 && op <= 0x9e) jump(UNARY_TESTS[op - 0x99](number()));
    else if (op >= 0x9f && op <= 0xa6) { const b = pop(); jump(BINARY_TESTS[op - 0x9f](pop(), b)); }
    else if (op === 0xa7) jump(true);
    else if (op === 0xac || op === 0xb0) return pop();
    else if (op === 0xb1) return undefined;
    else if (op === 0xb2) { const { name, descriptor } = reference(); stack.push(descriptor === 'Z' ? 0 : biomes[name]); p += 3; }
    else if (op === 0xb4) { stack.push((pop() as Fields)[reference().name]); p += 3; }
    else if (op === 0xb5) { const value = pop(); (pop() as Fields)[reference().name] = value; p += 3; }
    else if (op >= 0xb6 && op <= 0xb9) {
      const called = reference();
      const given = parametersOf(called.descriptor).map(pop).reverse();
      const object = op === 0xb8 ? null : pop();
      const own = called.owner === file.name && file.methods.find(({ name, descriptor }) => name === called.name && descriptor === called.descriptor);
      const result = own ? run(file, biomes, own, object, given) : callOther(called, object, given);
      if (!called.descriptor.endsWith(')V')) stack.push(result);
      p += op === 0xb9 ? 5 : 3;
    }
    else if (op === 0xbb) { stack.push({}); p += 3; }
    else if (op === 0xbd) { stack.push(new Array<Value>(number()).fill(null)); p += 3; }
    else if (op === 0xbe) { stack.push((pop() as Value[]).length); p += 1; }
    else if (op === 0xc6 || op === 0xc7) jump((pop() === null) === (op === 0xc6));
    else throw new Error(`Unknown instruction ${op}`);
  }
  throw new Error('Runs for too long');
}

const PARAMETERS = ['temperature', 'humidity', 'continentalness', 'erosion', 'depth', 'weirdness'];

/** As a pack would write it. */
function toBiomeSource(rows: [climate: number[], biome: string][]): Json {
  if (rows.length === 0 || rows.some(([climate, biome]) => climate.length !== 13 || !climate.every(Number.isFinite) || typeof biome !== 'string')) {
    throw new Error('Unexpected biome layout');
  }
  return {
    type: 'minecraft:multi_noise',
    biomes: rows.map(([climate, biome]) => ({
      biome,
      parameters: {
        ...Object.fromEntries(PARAMETERS.map((name, i) => [name, [climate[i * 2] / 10000, climate[i * 2 + 1] / 10000]])),
        offset: climate[12] / 10000,
      },
    })),
  };
}

/** Layouts of the overworld and the nether, given the classes that make them and the one that lists all biomes. */
export function readBiomeLayouts(overworld: Uint8Array<ArrayBuffer>, nether: Uint8Array<ArrayBuffer>, list: Uint8Array<ArrayBuffer>): { overworld: Json; nether: Json } {
  const biomes = biomesByField(new ClassFile(list));

  const builder = new ClassFile(overworld);
  const object: Fields = {};
  run(builder, biomes, builder.methods.find(({ name }) => name === '<init>')!, object, []);
  const rows: [number[], string][] = [];
  // The first method that hands everything to a consumer is the one Minecraft uses.
  const addBiomes = builder.methods.find(({ descriptor }) => descriptor === '(Ljava/util/function/Consumer;)V')!;
  run(builder, biomes, addBiomes, object, [(row: [number[], string]) => { rows.push(row); }]);

  const provider = new ClassFile(nether);
  const apply = provider.methods.find(({ name, code }) => name === 'apply' && code)!;
  const found = run(provider, biomes, apply, {}, [(biome: string) => biome]) as { list: [number[], string][] };

  return { overworld: toBiomeSource(rows), nether: toBiomeSource(found.list) };
}
