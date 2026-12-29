/** Reads the small part of JavaScript that `compileDensity` and `kernel` are written in. */

export type Expression =
  | { type: 'number'; value: number }
  | { type: 'boolean'; value: boolean }
  | { type: 'name'; name: string }
  | { type: 'unary'; operator: '-' | '!'; value: Expression }
  | { type: 'binary'; operator: string; left: Expression; right: Expression }
  | { type: 'logical'; operator: '&&' | '||'; left: Expression; right: Expression }
  | { type: 'choice'; test: Expression; yes: Expression; no: Expression }
  | { type: 'assign'; operator: string; target: Expression; value: Expression }
  /** `object[index]` */
  | { type: 'item'; object: string; index: Expression }
  /** `name(…)`, `object.name(…)` or `object[index].name(…)` */
  | { type: 'call'; object: Expression | null; name: string; values: Expression[] };

export type Statement =
  | { type: 'declare'; name: string; value: Expression | null }
  | { type: 'do'; value: Expression }
  | { type: 'return'; value: Expression | null }
  | { type: 'block'; body: Statement[] }
  | { type: 'if'; test: Expression; yes: Statement; no: Statement | null }
  | { type: 'loop'; start: Statement | null; test: Expression | null; next: Expression | null; body: Statement }
  | { type: 'switch'; value: Expression; cases: { value: Expression; body: Statement[] }[] }
  | { type: 'break' }
  | { type: 'continue' };

export interface FunctionCode {
  name: string;
  parameters: string[];
  body: Statement;
}

export interface Program {
  variables: { name: string; value: Expression | null }[];
  functions: FunctionCode[];
  /** Those of the object returned at the end. */
  methods: FunctionCode[];
}

const TOKEN = /\s+|\/\*[\s\S]*?\*\/|(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([A-Za-z_$][\w$]*)|('[^']*'|>>>=?|===|!==|<<=?|>>=?|<=|>=|&&|\|\||\+\+|--|[-+*/&|]=|[-+*/&|<>=!?:;,.(){}[\]])/y;

const LEVELS = [['|'], ['&'], ['===', '!=='], ['<', '>', '<=', '>='], ['<<', '>>', '>>>'], ['+', '-'], ['*', '/']];
const ASSIGNMENTS = new Set(['=', '+=', '-=', '*=', '/=']);

function split(source: string): string[] {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const from = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`Cannot read "${source.slice(from, from + 40)}"`);
    const token = match[1] ?? match[2] ?? match[3];
    if (token !== undefined) tokens.push(token);
  }
  return tokens;
}

export function parse(source: string): Program {
  const tokens = split(source);
  let at = 0;

  const accept = (token: string) => {
    if (tokens[at] !== token) return false;
    at += 1;
    return true;
  };
  const expect = (token: string) => {
    if (!accept(token)) throw new Error(`Expected "${token}" before "${tokens.slice(at, at + 8).join(' ')}"`);
  };
  const name = () => {
    const token = tokens[at];
    if (token === undefined || !/^[A-Za-z_$]/.test(token)) throw new Error(`Expected a name instead of "${token}"`);
    at += 1;
    return token;
  };
  /** Items separated by commas, up to `end`. */
  const list = <T>(end: string, item: () => T): T[] => {
    const items: T[] = [];
    while (!accept(end)) {
      items.push(item());
      if (tokens[at] !== end) expect(',');
    }
    return items;
  };

  const primary = (): Expression => {
    if (accept('(')) {
      const value = expression();
      expect(')');
      return value;
    }
    if (/^[\d.]/.test(tokens[at] ?? '')) {
      at += 1;
      return { type: 'number', value: Number(tokens[at - 1]) };
    }
    const first = name();
    if (first === 'true' || first === 'false') return { type: 'boolean', value: first === 'true' };
    if (first === 'null') return { type: 'number', value: 0 };
    let value: Expression = { type: 'name', name: first };
    for (;;) {
      if (accept('[')) {
        value = { type: 'item', object: first, index: expression() };
        expect(']');
      } else if (accept('.')) {
        const member = name();
        // Fields are only used where nothing is translated.
        value = accept('(') ? { type: 'call', object: value, name: member, values: list(')', expression) } : { type: 'name', name: `${first}.${member}` };
      } else if (accept('(')) value = { type: 'call', object: null, name: first, values: list(')', expression) };
      else return value;
    }
  };

  const unary = (): Expression => {
    if (accept('-')) {
      const value = unary();
      return value.type === 'number' ? { type: 'number', value: -value.value } : { type: 'unary', operator: '-', value };
    }
    if (accept('!')) return { type: 'unary', operator: '!', value: unary() };
    const value = primary();
    for (const operator of ['+', '-']) {
      if (accept(operator + operator)) return { type: 'assign', operator: `${operator}=`, target: value, value: { type: 'number', value: 1 } };
    }
    return value;
  };

  const binary = (level: number): Expression => {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (LEVELS[level].includes(tokens[at])) {
      const operator = tokens[at];
      at += 1;
      left = { type: 'binary', operator, left, right: binary(level + 1) };
    }
    return left;
  };

  const logical = (operator: '&&' | '||', next: () => Expression): Expression => {
    let left = next();
    while (accept(operator)) left = { type: 'logical', operator, left, right: next() };
    return left;
  };

  const expression = (): Expression => {
    const test = logical('||', () => logical('&&', () => binary(0)));
    const operator = tokens[at];
    if (ASSIGNMENTS.has(operator)) {
      at += 1;
      return { type: 'assign', operator, target: test, value: expression() };
    }
    if (!accept('?')) return test;
    const yes = expression();
    expect(':');
    return { type: 'choice', test, yes, no: expression() };
  };

  const declarations = (): { name: string; value: Expression | null }[] => {
    const result: { name: string; value: Expression | null }[] = [];
    do {
      const variable = name();
      let value: Expression | null = null;
      if (accept('=')) {
        // The only thing ever created is an array, whose place is chosen elsewhere.
        if (accept('new')) primary();
        else value = expression();
      }
      result.push({ name: variable, value });
    } while (accept(','));
    return result;
  };

  const declare = (): Statement => {
    const body = declarations().map(({ name: variable, value }): Statement => ({ type: 'declare', name: variable, value }));
    return body.length === 1 ? body[0] : { type: 'block', body };
  };

  const block = (): Statement => {
    expect('{');
    const body: Statement[] = [];
    while (!accept('}')) body.push(statement());
    return { type: 'block', body };
  };

  const statement = (): Statement => {
    if (tokens[at] === '{') return block();
    if (accept(';')) return { type: 'block', body: [] };
    if (accept('if')) {
      expect('(');
      const test = expression();
      expect(')');
      const yes = statement();
      return { type: 'if', test, yes, no: accept('else') ? statement() : null };
    }
    if (accept('while')) {
      expect('(');
      const test = expression();
      expect(')');
      return { type: 'loop', start: null, test, next: null, body: statement() };
    }
    if (accept('for')) {
      expect('(');
      const start = accept('let') ? declare() : null;
      expect(';');
      const test = tokens[at] === ';' ? null : expression();
      expect(';');
      const next = tokens[at] === ')' ? null : expression();
      expect(')');
      return { type: 'loop', start, test, next, body: statement() };
    }
    if (accept('switch')) {
      expect('(');
      const value = expression();
      expect(')');
      expect('{');
      const cases: { value: Expression; body: Statement[] }[] = [];
      while (!accept('}')) {
        expect('case');
        const key = expression();
        expect(':');
        const body: Statement[] = [];
        while (tokens[at] !== 'case' && tokens[at] !== '}') body.push(statement());
        // Cases are translated on their own, so none may run on into the next.
        if (body.at(-1)?.type !== 'return') throw new Error('A case without return');
        cases.push({ value: key, body });
      }
      return { type: 'switch', value, cases };
    }
    let result: Statement;
    if (accept('const') || accept('let')) result = declare();
    else if (accept('return')) result = { type: 'return', value: tokens[at] === ';' || tokens[at] === '}' ? null : expression() };
    else if (accept('break')) result = { type: 'break' };
    else if (accept('continue')) result = { type: 'continue' };
    else result = { type: 'do', value: expression() };
    if (tokens[at] !== '}') expect(';');
    return result;
  };

  const functionCode = (): FunctionCode => {
    const title = name();
    expect('(');
    return { name: title, parameters: list(')', name), body: block() };
  };

  const program: Program = { variables: [], functions: [], methods: [] };
  if (tokens[0] === "'use strict'") at = 2;
  while (at < tokens.length) {
    if (accept('function')) program.functions.push(functionCode());
    else if (accept('let') || accept('const')) {
      program.variables.push(...declarations());
      expect(';');
    } else {
      expect('return');
      expect('{');
      program.methods.push(...list('}', functionCode));
      accept(';');
    }
  }
  return program;
}
