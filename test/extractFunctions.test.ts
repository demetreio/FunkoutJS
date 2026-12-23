import { expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import preact from 'preact/compat';
import ts from 'typescript';
import { extractFunctions, type FunctionSelection } from '../src';
import { tempDir } from './tempDir';

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) ? bindingNames(element.name) : [],
  );
}

function topLevel(code: string, file = 'input.ts') {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  return source.statements.flatMap((stmt) => {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) return [stmt.name.text];
    if (ts.isVariableStatement(stmt)) {
      return stmt.declarationList.declarations.flatMap((d) => bindingNames(d.name));
    }
    return [];
  });
}

async function checkBehavior(code: string, expression: string, selection?: FunctionSelection) {
  const output = await extractFunctions(code, 'input.js', selection);
  const [before, after] = [code, output].map((source) =>
    runInNewContext(`${source}\n;${expression}`),
  );
  expect(after).toStrictEqual(before);
  return output;
}

test('tracks destructured bindings and helpers lifted from anonymous default exports', async () => {
  const code = `
    const { size: count, items: [first, , ...rest] } = { size: 2, items: [3, 4, 5] };
    export default function () {
      function add(a: number, b: number) { return a + b; }
      return add(count, first) + rest.length;
    }
  `;
  expect(topLevel(code)).toStrictEqual(['count', 'first', 'rest']);
  const output = await extractFunctions(code);
  expect(topLevel(output)).toStrictEqual(['count', 'first', 'rest', 'add']);
});

test('lifts deep helpers once in source order without moving top-level code', async () => {
  const code = `
    const calls = [];
    calls.push(outer(3));
    function outer(n) {
      return first(n) + last();
      function first(x) {
        function twice(v) { return v * 2; }
        return twice(x);
      }
      function last() { return 1; }
    }
    calls.push(outer(5));
  `;
  const output = await checkBehavior(code, "calls.join(',')");
  expect(topLevel(output)).toStrictEqual(['calls', 'outer', 'first', 'twice', 'last']);
  expect(output.match(/function twice/g) || []).toHaveLength(1);
  expect(await extractFunctions(output, 'input.js')).toBe(output);
});

test('lifts mutually recursive siblings and retains file-scope dependencies', async () => {
  const output = await checkBehavior(
    `
    const zero = 0;
    function parity(n) {
      function even(x) { return x === zero || odd(x - 1); }
      function odd(x) { return x !== zero && even(x - 1); }
      return even(n);
    }
  `,
    'parity(4) && !parity(3)',
  );
  expect(topLevel(output)).toStrictEqual(['zero', 'parity', 'even', 'odd']);
});

test('distinguishes property names from bindings and preserves file pragmas', async () => {
  const output = await checkBehavior(
    `// @ts-check
    const config = { size: 2 };
    function run() {
      const size = () => config.size
      return size()
    }
  `,
    'run()',
  );
  expect(topLevel(output)).toStrictEqual(['size', 'config', 'run']);
  expect(output.startsWith('// @ts-check')).toBeTruthy();
});

test('script helpers cannot overwrite or be overwritten by global properties', async () => {
  for (const property of ['globalThis.helper', "globalThis['helper']", 'this.helper']) {
    const output = await checkBehavior(
      `
        ${property} = () => 9;
        function outer() {
          function helper() { return 1; }
          function independent() { return 2; }
          return helper() + independent();
        }
      `,
      'outer()',
    );
    expect(topLevel(output)).toStrictEqual(['outer', 'independent']);
  }
  const dynamic = `
    globalThis["hel" + "per"] = () => 9;
    function outer() { function helper() { return 1; } return helper(); }
  `;
  await checkBehavior(dynamic, 'outer()');
});

test('a local variable named self does not block unrelated helpers', async () => {
  const output = await checkBehavior(
    `function outer(self) {
       function helper() { return 1; }
       return self.helper + helper();
     }`,
    'outer({ helper: 2 })',
  );
  expect(topLevel(output)).toStrictEqual(['outer', 'helper']);
});

test('indirect eval cannot see new global bindings after refactoring', async () => {
  for (const access of [
    'globalThis.eval',
    "globalThis['eval']",
    'this.eval',
    'globalThis?.[`eval`]',
  ]) {
    const code = `
      function outer() {
        function helper() {}
        const local = () => 1;
        return ${access}('typeof helper + ":" + typeof local');
      }
    `;
    const output = await checkBehavior(code, 'outer()');
    expect(output).toBe(code);
  }
});

test('an eval reference saved for later also prevents lifting', async () => {
  for (const binding of [
    "const inspect = globalThis['eval'];",
    'const { eval: inspect } = globalThis;',
    "const inspect = globalThis['ev' + 'al'];",
  ]) {
    const code = `
      ${binding}
      function outer() { const helper = () => 1; return inspect("typeof helper"); }
    `;
    expect(await checkBehavior(code, 'outer()')).toBe(code);
  }
});

test('sloppy caller access preserves the helper identity of each invocation', async () => {
  for (const body of [
    'return inspect.caller;',
    "return inspect['caller'];",
    "return inspect['cal' + 'ler'];",
    'const { caller: calledBy } = inspect; return calledBy;',
    "const { ['cal' + 'ler']: calledBy } = inspect; return calledBy;",
    "let calledBy; ({ ['cal' + 'ler']: calledBy } = inspect); return calledBy;",
  ]) {
    const code = `
      function inspect() { ${body} }
      function outer() {
        function helper() { return inspect(); }
        return helper();
      }
    `;
    expect(await checkBehavior(code, 'outer() === outer()')).toBe(code);
  }
});

test('escaped strict directives leave the script in sloppy mode', async () => {
  const code = String.raw`
    'use\x20strict';
    function inspect() { return inspect.caller; }
    function outer() { const helper = function () { return inspect(); }; return helper(); }
  `;
  expect(await checkBehavior(code, 'outer() === outer()', { kinds: ['anonymous'] })).toBe(code);
});

test('the Function constructor cannot observe new script globals', async () => {
  for (const access of [
    'Function',
    'new Function',
    'globalThis.Function',
    "globalThis['Function']",
    '(() => {}).constructor',
    "(function () {})['constructor']",
  ]) {
    const code = `
      'use strict';
      function outer() {
        function helper() {}
        const local = () => 1;
        return ${access}('return typeof helper + ":" + typeof local')();
      }
    `;
    expect(await checkBehavior(code, 'outer()')).toBe(code);
  }
  const saved = `
    const inspect = Function;
    function outer() { const helper = () => 1; return inspect('return typeof helper')(); }
  `;
  expect(await checkBehavior(saved, 'outer()')).toBe(saved);
});

test('strict caller access and module references to Function still allow safe lifts', async () => {
  const strict = `
    'use strict';
    function outer(data) { function helper() { return 1; } return data.caller + helper(); }
  `;
  expect(topLevel(await checkBehavior(strict, 'outer({ caller: 2 })'))).toStrictEqual([
    'outer',
    'helper',
  ]);
  const moduleCode = `
    export function outer() {
      function helper() { return 1; }
      return helper() + Function('return 2')();
    }
  `;
  expect(topLevel(await extractFunctions(moduleCode, 'case.mjs'))).toStrictEqual([
    'outer',
    'helper',
  ]);
});

test('keeps local reads, writes, shorthand references and their callers together', async () => {
  const output = await checkBehavior(
    `
    const offset = 100;
    function outer(offset) {
      let total = 0;
      function invoke() { return sum(); }
      function sum() { total += read().offset; return total; }
      function read() { return {offset}; }
      function square(n) { return n * n; }
      return square(invoke() + invoke());
    }
  `,
    'outer(3) + outer(5)',
  );
  expect(topLevel(output)).toStrictEqual(['offset', 'outer', 'square']);
});

test('destructuring assignment defaults retain the enclosing parameter', async () => {
  for (const prefix of ['', 'const n = 0;']) {
    for (const binding of ['function read(obj)', 'const read = (obj) =>']) {
      const code = `
        ${prefix}
        function outer(n) {
          ${binding} {
            let value;
            ({ value = n } = obj);
            return value;
          };
          function independent() { return 1; }
          return read({}) + independent();
        }
      `;
      const output = await checkBehavior(code, 'outer(10)');
      expect(topLevel(output)).toStrictEqual([...(prefix ? ['n'] : []), 'outer', 'independent']);
    }
  }
});

test('formatting a refactor preserves the raw data of tagged templates', async () => {
  const code = [
    'const css = String.raw;',
    'function render() {',
    '  function color() { return "red"; }',
    '  return css`.item{color:${color()}}`;',
    '}',
  ].join('\n');
  const output = await checkBehavior(code, 'render()');
  expect(topLevel(output)).toStrictEqual(['css', 'render', 'color']);
});

test('does not capture global references or merge helpers from different scopes', async () => {
  const output = await checkBehavior(
    `
    function one() { function helper() { return 1; } return helper(); }
    function two() { function helper() { return 2; } return helper(); }
    function three() { function missing() { return 3; } return missing(); }
    function four() { function one() { return 4; } return one(); }
    function probe() { return typeof missing; }
  `,
    "[one(), two(), three(), four(), probe()].join(',')",
  );
  expect(topLevel(output)).toStrictEqual(['one', 'two', 'three', 'four', 'probe']);
});

test('preserves escaping function identity, reassignment, and per-call state', async () => {
  const output = await checkBehavior(
    `
    function factory() { function get() {} return get; }
    function named() { const fn = function inner() { return inner; }; return fn(); }
    function count() {
      function tick() { return ++tick.value; }
      tick.value = 0;
      return tick();
    }
    function reassign(flag) {
      function result() { return 1; }
      if (flag) result = () => 2;
      return result();
    }
  `,
    "[factory() === factory(), named() === named(), count(), reassign(true), reassign(false)].join(',')",
  );
  expect(topLevel(output)).toStrictEqual(['factory', 'named', 'count', 'reassign']);
});

for (const kind of ['function*', 'async function*']) {
  test(`${kind} declarations and expressions keep per-call iterator prototypes`, async () => {
    for (const helper of [
      `${kind} generate() { yield 1; }`,
      `const generate = ${kind} () { yield 1; };`,
    ]) {
      const output = await checkBehavior(
        `function factory() {
          ${helper}
          function independent() { return 1; }
          independent();
          return generate();
        }`,
        `const first = Object.getPrototypeOf(factory());
         first.marker = 1;
         const second = Object.getPrototypeOf(factory());
         first !== second && !('marker' in second)`,
      );
      expect(topLevel(output)).toStrictEqual(['factory', 'independent']);
    }
  });
}

test('handles arrows, function expressions and calls before the outer declaration', async () => {
  const output = await checkBehavior(
    `
    "use strict";
    const result = run(5);
    function run(value) {
      const add = (a, b) => a + b;
      const increment = function plusOne(n) { return n + 1; };
      return add(increment(value), value);
    }
  `,
    'result',
  );
  expect(topLevel(output)).toStrictEqual(['add', 'increment', 'result', 'run']);
  expect(output.startsWith('"use strict"')).toBeTruthy();
});

test('selects anonymous expressions and arrows through parentheses without lifting closures', async () => {
  const code = `
    function outer(n) {
      const twice = (function (x) { return x * 2; });
      const point = ((x) => ({ x }));
      const named = function plusOne(x) { return x + 1; };
      const captured = () => n;
      return named(point((twice)(captured())).x);
    }
  `;
  const run = 'outer(4) + outer(8)';
  const anonymous = await checkBehavior(code, run, { kinds: ['anonymous'] });
  expect(topLevel(anonymous)).toStrictEqual(['twice', 'point', 'outer']);
  const expressions = await checkBehavior(code, run, { kinds: ['expression'] });
  expect(topLevel(expressions)).toStrictEqual(['twice', 'named', 'outer']);
  const named = await checkBehavior(code, run, { excludeKinds: ['anonymous'] });
  expect(topLevel(named)).toStrictEqual(['named', 'outer']);
});

test('one-line selection uses the original source and exclusions take priority', async () => {
  const code = `
    function run(n) {
      function increment(x) { return x + 1; }
      const twice = x => 2 * x;
      const slow = async () => 1;
      const square = x =>
        x * x;
      return square(twice(increment(n)));
    }
  `.replace(/\n/g, '\r\n');
  const result = await checkBehavior(code, 'run(2)', {
    kinds: ['one-line'],
    excludeKinds: ['async'],
  });
  expect(topLevel(result)).toStrictEqual(['twice', 'run', 'increment']);
  const arrows = await extractFunctions(code, {
    fileName: 'case.js',
    kinds: ['arrow'],
    excludeKinds: ['one-line'],
  });
  expect(topLevel(arrows)).toStrictEqual(['square', 'run']);
  expect(await extractFunctions(code, { kinds: [] })).toBe(code);
});

test('selection respects dependencies on excluded siblings and searches unselected parents', async () => {
  const code = `
    function run(x) {
      function base(n) { return n + 1; }
      const dependent = n => base(n);
      function nested(n) { const independent = y => y * 2; return independent(n); }
      return dependent(nested(x));
    }
  `;
  const output = await checkBehavior(code, 'run(3)', { kinds: ['arrow'] });
  expect(topLevel(output)).toStrictEqual(['independent', 'run']);
  const both = await checkBehavior(code, 'run(3)', { kinds: ['declaration', 'arrow'] });
  expect(topLevel(both)).toStrictEqual(['dependent', 'independent', 'run', 'base', 'nested']);
});

test('anonymous IIFEs get fresh names and keep argument evaluation at the call site', async () => {
  const code = `
    const anonymousHelper1 = 10;
    function run(n) {
      return (function (x) { return x + 1; })(++n) + ((x) => x * 2)(n) + anonymousHelper1;
    }
  `;
  const output = await checkBehavior(code, 'run(2) + run(5)', { kinds: ['iife'] });
  expect(topLevel(output)).toStrictEqual([
    'anonymousHelper2',
    'anonymousHelper3',
    'anonymousHelper1',
    'run',
  ]);
  expect(output).toMatch(/anonymousHelper2\(\+\+n\)/);
  expect(await extractFunctions(output, 'input.js')).toBe(output);
  expect(await extractFunctions(code, 'input.js', { excludeKinds: ['iife'] })).toBe(code);
});

test('nested anonymous calls can move with declarations but keep local captures and this', async () => {
  const code = `
    function run(n) {
      function constant() { return (() => (function () { return 3; })())(); }
      return constant() + (() => n)() + (function () { return arguments[0]; })(2);
    }
  `;
  const output = await checkBehavior(code, 'run(5) + run(2)');
  expect(topLevel(output)).toStrictEqual([
    'anonymousHelper1',
    'anonymousHelper2',
    'run',
    'constant',
  ]);
  const self = 'function run() { return (() => this.n)(); }';
  expect(await checkBehavior(self, 'run.call({n: 2})')).toBe(self);
});

test('IIFEs with contextual types or import cycles stay in place', async () => {
  for (const code of [
    'function run() { return ((x) => x * 2)(3); }',
    'function run(): { ok: true } { return (() => ({ ok: true }))(); }',
    'import "./other"; export function run() { return (() => 42)(); }',
    'const alreadyTopLevel = (() => 42)();',
  ]) {
    expect(await extractFunctions(code, { kinds: ['iife'] })).toBe(code);
  }
  const typed = 'function run() { return ((x: number) => x * 2)(3); }';
  const output = await extractFunctions(typed, { kinds: ['one-line'] });
  checkTypes(output, 'case.ts');
  expect(topLevel(output)).toStrictEqual(['anonymousHelper1', 'run']);
});

test('keeps returned functions, callback identities and resource lifetimes local', async () => {
  const code = `
    function make() { const helper = function () { return 1; }; return helper; }
    function save(fn) { return fn; }
    function callback() { return save(x => x + 1); }
  `;
  const output = await checkBehavior(code, 'make() !== make() && callback() !== callback()', {
    kinds: ['one-line', 'anonymous'],
  });
  expect(output).toBe(code);
  const resource = 'async function outer() { await using helper = () => 1; return helper(); }';
  expect(await extractFunctions(resource, { kinds: ['arrow'] })).toBe(resource);
});

test('preserves type wrappers and refuses to lift a local type dependency', async () => {
  const code = `
    function run() {
      type Local = (x: number) => number;
      const local = ((x: number) => x + 1) as Local;
      const twice = ((x: number) => x * 2) satisfies ((x: number) => number);
      return local(twice(3));
    }
  `;
  const output = await extractFunctions(code, { kinds: ['arrow'] });
  expect(topLevel(output)).toStrictEqual(['twice', 'run']);
  expect(output).toMatch(/satisfies/);
  checkTypes(output, 'case.ts');
});

test('a cyclic import can call an exported function before module evaluation', async () => {
  const cwd = tempDir();
  const code = `
    import "./caller.mjs";
    export function run() {
      const helper = () => 42;
      return helper();
    }
  `;
  writeFileSync(
    path.join(cwd, 'caller.mjs'),
    'import { run } from "./entry.mjs"; process.stdout.write(JSON.stringify(run()));',
  );
  for (const source of [code, await extractFunctions(code, 'entry.mjs')]) {
    writeFileSync(path.join(cwd, 'entry.mjs'), source);
    const result = spawnSync(process.execPath, ['entry.mjs'], {
      cwd,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('42');
  }
});

test('runtime re-exports can form cycles, but type-only imports cannot', async () => {
  const run = 'export function run() { const helper = () => 1; return helper(); }';
  const reexport = 'export * from "./caller"; ' + run;
  expect(await extractFunctions(reexport)).toBe(reexport);
  const types = 'import type { Foo } from "./types"; ' + run;
  expect(topLevel(await extractFunctions(types))).toStrictEqual(['helper', 'run']);
  const unused = 'import "./dep"; export function f() { const unused = () => 1; }';
  expect(topLevel(await extractFunctions(unused))).toStrictEqual(['unused', 'f']);
});

test('leaves context-dependent helpers, block declarations and early const calls in place', async () => {
  for (const code of [
    'function f() { const get = () => this.x; return get(); }',
    'function f() { const get = () => arguments[0]; return get(); }',
    'function f() { const get = () => new.target; return get(); }',
    'function f(x) { if (x) { function get() {} return get(); } }',
    'function f() { return get(); const get = () => 2; }',
    'function f() { return later(); const get = () => 2; function later(){return get();} }',
    "function f() { function get() {} return eval('get()'); }",
    "function f() { function get() {} 'use strict'; return this; }",
  ]) {
    expect(await extractFunctions(code, 'input.js')).toBe(code);
  }
});

test('does not move helpers that depend on local types or split overloads', async () => {
  const code = `
    export function outer<T>(value: T) {
      type Local = { value: T };
      function get(arg: T): Local { return {value: arg}; }
      function parse(a: string): number;
      function parse(a: number): number;
      function parse(a: string | number) { return Number(a); }
      return [get(value), parse(2)];
    }`;
  expect(await extractFunctions(code)).toBe(code);
});

function checkTypes(code: string, file: string, ambient?: string) {
  const options: ts.CompilerOptions = {
    allowJs: true,
    checkJs: true,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2019,
    types: [],
  };
  // Keep the fixture in memory but let TypeScript load its real standard libraries.
  const files = new Map([[file, code]]);
  if (ambient) files.set('globals.d.ts', ambient);
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([...files.keys()], options, {
    ...host,
    getSourceFile(name, target, ...args) {
      const text = files.get(name);
      return text === undefined
        ? host.getSourceFile(name, target, ...args)
        : ts.createSourceFile(name, text, target, true);
    },
  });
  expect(ts.getPreEmitDiagnostics(program).map((d) => d.messageText)).toStrictEqual([]);
}

test('a local Object cannot shadow the CommonJS export initializer', async () => {
  const code = `
    export function outer() {
      function Object() { return 1; }
      function independent() { return 2; }
      return Object() + independent();
    }
  `;
  const output = await extractFunctions(code);
  for (const source of [code, output]) {
    const js = ts.transpile(source, {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
    });
    expect(runInNewContext(`${js}\nexports.outer()`, { exports: {} })).toBe(3);
  }
  expect(topLevel(output)).toStrictEqual(['outer', 'independent']);
});

test('script helpers cannot redeclare DOM globals', async () => {
  const code = `
    function outer() {
      const open = () => true;
      const independent = () => false;
      return open() || independent();
    }
  `;
  const output = await extractFunctions(code);
  checkTypes(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(topLevel(output)).toStrictEqual(['independent', 'outer']);
});

test('guards on values inferred by Array.find still apply after extraction', async () => {
  const code = `
    const item = [1, 2].find(x => x > 1);
    export function outer() {
      if (item === undefined) return;
      const read = () => item + 1;
      const independent = () => 2;
      return read() + independent();
    }
  `;
  const output = await extractFunctions(code);
  checkTypes(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(topLevel(output)).toStrictEqual(['independent', 'item', 'outer']);
});

test('guards on ambient values declared in other files still apply after extraction', async () => {
  const ambient = 'declare const value: { n: number } | undefined;';
  const code = `
    export function outer() {
      if (!value) return;
      const read = () => value.n;
      const independent = () => 2;
      return read() + independent();
    }
  `;
  const output = await extractFunctions(code);
  checkTypes(code, 'case.ts', ambient);
  checkTypes(output, 'case.ts', ambient);
  expect(topLevel(output)).toStrictEqual(['independent', 'outer']);
});

test('checkJs preserves IIFE parameter inference without a file pragma', async () => {
  const code = `
    function run() {
      const independent = () => 3;
      return ((x) => x * 2)(independent());
    }
  `;
  const options = { fileName: 'input.js', checkJs: true };
  const output = await extractFunctions(code, options);
  checkTypes(code, options.fileName);
  checkTypes(output, options.fileName);
  expect(topLevel(output, options.fileName)).toStrictEqual(['independent', 'run']);
});

test('an unresolved initializer can hide a narrowed external return type', async () => {
  const ambient = 'declare function lookup(): { n: number } | undefined;';
  const code = `
    const item = lookup();
    export function outer() {
      if (!item) return;
      const read = () => item.n;
      return read();
    }
  `;
  checkTypes(code, 'case.ts', ambient);
  expect(await extractFunctions(code)).toBe(code);
});

test('keeps helpers that depend on enclosing narrowing of a file-scope binding', async () => {
  const code = `
    declare const value: { n: number } | undefined;
    function outer() {
      if (!value) return;
      const helper = () => value.n;
      return helper();
    }
  `;
  checkTypes(code, 'case.ts');
  const output = await extractFunctions(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(output).toBe(code);
});

test('narrowing can make an optional property visible even on assignable union members', async () => {
  const code = `
    declare const value: { id: number } | { id: number; label?: string };
    function outer() {
      const readId = () => value.id;
      if (!('label' in value)) return;
      const readLabel = function () { return value.label; };
      return [readLabel(), readId()];
    }
  `;
  checkTypes(code, 'case.ts');
  const output = await extractFunctions(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(topLevel(output)).toStrictEqual(['readId', 'value', 'outer']);
});

test('narrowing in a shorthand property is preserved in the return type', async () => {
  const code = `
    declare const value: string | number;
    function outer(): { value: string } | undefined {
      if (typeof value !== 'string') return;
      const helper = () => ({ value });
      return helper();
    }
  `;
  checkTypes(code, 'case.ts');
  const output = await extractFunctions(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(output).toBe(code);

  const literal =
    'const n = 42; function outer() { const helper = () => ({ n }); return helper(); }';
  expect(topLevel(await extractFunctions(literal))).toStrictEqual(['helper', 'n', 'outer']);
});

test('polymorphic this types stay inside their class', async () => {
  const code = `
    export class C {
      m() {
        const helper = (): this | null => null;
        return helper();
      }
    }
  `;
  checkTypes(code, 'case.ts');
  const output = await extractFunctions(code, 'case.ts');
  checkTypes(output, 'case.ts');
  expect(output).toBe(code);
});

test('JSDoc types can capture an outer template even inside a helper body', async () => {
  const code = `// @ts-check
    /**
     * @template T
     * @param {T} value
     */
    function outer(value) {
      /** @param {T} x */
      function identity(x) { return x; }
      function empty() {
        /** @type {T | null} */
        const result = null;
        return result;
      }
      /** @param {number} x */
      function independent(x) { return x * 2; }
      return [identity(value), empty(), independent(2)];
    }
  `;
  checkTypes(code, 'case.js');
  const output = await extractFunctions(code, 'case.js');
  checkTypes(output, 'case.js');
  expect(topLevel(output, 'case.js')).toStrictEqual(['outer', 'independent']);
});

test('preserves JSX factories and finds helpers inside inline callbacks', async () => {
  const source = `
    function render(React, items) {
      function item(x) { return <li>{x}</li>; }
      return items.map(x => {
        function increment(n) { return n + 1; }
        return item(increment(x));
      });
    }
  `;
  const output = await extractFunctions(source, 'render.jsx');
  expect(topLevel(output, 'render.jsx')).toStrictEqual(['render', 'increment']);
  expect(output).toMatch(/function item\(x\)/);
});

test('keeps comments, identical text inside strings, and automatic semicolon boundaries', async () => {
  const code = `
    function outer() {
      const text = " function inner() { return 1; }"
      /* helper */ function inner() { return 1; } // trailing
      (function () {})()
      return text + inner()
    }
  `;
  const output = await checkBehavior(code, 'outer()', { excludeKinds: ['iife'] });
  expect(topLevel(output)).toStrictEqual(['outer', 'inner']);
  expect(output).toMatch(/\/\* helper \*\//);
  expect(output).toMatch(/\/\/ trailing/);
  const all = await checkBehavior(code, 'outer()');
  expect(topLevel(all)).toStrictEqual(['anonymousHelper1', 'outer', 'inner']);
});

test('finds helpers inside TSX event handlers but keeps stateful callbacks local', async () => {
  const code = readFileSync(path.join(__dirname, '../samples/sample.tsx'), 'utf8');
  const output = await extractFunctions(code, 'sample.tsx');
  expect(topLevel(output, 'sample.tsx')).toStrictEqual([
    'MathOperations',
    'makeHandler',
    'parseNumber',
  ]);
  expect(output).toMatch(/export default function MathOperations/);
  expect(output).toMatch(/onClick=\{add\}/);
  expect(output).toMatch(/const add = /);
});

test('the TSX example accepts input and computes the same results after extraction', async () => {
  const code = readFileSync(path.join(__dirname, '../samples/sample.tsx'), 'utf8');
  for (const source of [code, await extractFunctions(code, 'sample.tsx')]) {
    const { outputText, diagnostics } = ts.transpileModule(source, {
      fileName: 'sample.tsx',
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        module: ts.ModuleKind.CommonJS,
      },
      reportDiagnostics: true,
    });
    expect(diagnostics).toStrictEqual([]);

    // Use real Preact elements and keep hook state between manual renders.
    const state: number[] = [];
    let hook = 0;
    const alerts: string[] = [];
    type Input = { props: { oninput(event: { currentTarget: { value: string } }): void } };
    type Button = { props: { onClick(): void } };
    type Result = { props: { children: [string, number] } };
    type Children = [Input, Input, Button, Button, Button, Button, Result];
    const Component: () => { props: { children: Children } } = runInNewContext(
      `${outputText}\nexports.default`,
      {
        exports: {},
        alert: alerts.push.bind(alerts),
        require: () => ({
          default: preact,
          useState(initial: number): [number, (value: number) => void] {
            const index = hook++;
            return [
              state[index] ?? initial,
              (value) => {
                state[index] = value;
              },
            ];
          },
        }),
      },
    );
    function render() {
      hook = 0;
      const [first, second, add, subtract, multiply, divide, result] = Component().props.children;
      return {
        first: first.props,
        second: second.props,
        buttons: { add, subtract, multiply, divide },
        result: result.props.children[1],
      };
    }
    const { first, second } = render();
    first.oninput({ currentTarget: { value: '12' } });
    second.oninput({ currentTarget: { value: '3' } });
    const results = Object.values(render().buttons).map((button) => {
      button.props.onClick();
      return render().result;
    });
    expect(results).toStrictEqual([15, 9, 36, 4]);
    second.oninput({ currentTarget: { value: '0' } });
    render().buttons.divide.props.onClick();
    expect(alerts).toStrictEqual(['Cannot divide by zero.']);
  }
});

test('leaves files without helpers untouched and reports malformed input', async () => {
  for (const source of ['', '// comment only', 'export const square = x => x * x;']) {
    expect(await extractFunctions(source)).toBe(source);
  }
  await expect(extractFunctions('function broken( {', 'bad.ts')).rejects.toThrow(/bad\.ts:1:/);
});
