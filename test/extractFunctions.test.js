const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const { extractFunctions } = require('..');

function topLevel(code, file = 'input.ts') {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  return source.statements.flatMap((stmt) => {
    if (ts.isFunctionDeclaration(stmt)) return [stmt.name.text];
    if (ts.isVariableStatement(stmt)) {
      return stmt.declarationList.declarations.map((d) => d.name.text);
    }
    return [];
  });
}

async function checkBehavior(code, expression) {
  const output = await extractFunctions(code, 'input.js');
  const evaluate = (source) => runInNewContext(`${source}\n;${expression}`);
  assert.deepEqual(evaluate(output), evaluate(code));
  return output;
}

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
  assert.deepEqual(topLevel(output), ['calls', 'outer', 'first', 'twice', 'last']);
  assert.equal((output.match(/function twice/g) || []).length, 1);
  assert.equal(await extractFunctions(output, 'input.js'), output);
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
  assert.deepEqual(topLevel(output), ['zero', 'parity', 'even', 'odd']);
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
  assert.deepEqual(topLevel(output), ['size', 'config', 'run']);
  assert.ok(output.startsWith('// @ts-check'));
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
    assert.deepEqual(topLevel(output), ['outer', 'independent']);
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
  assert.deepEqual(topLevel(output), ['outer', 'helper']);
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
    assert.equal(output, code);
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
    assert.equal(await checkBehavior(code, 'outer()'), code);
  }
});

test('sloppy caller access preserves the helper identity of each invocation', async () => {
  for (const body of [
    'return inspect.caller;',
    "return inspect['caller'];",
    'const { caller: calledBy } = inspect; return calledBy;',
  ]) {
    const code = `
      function inspect() { ${body} }
      function outer() {
        function helper() { return inspect(); }
        return helper();
      }
    `;
    assert.equal(await checkBehavior(code, 'outer() === outer()'), code);
  }
});

test('the Function constructor cannot observe new script globals', async () => {
  for (const access of [
    'Function',
    'new Function',
    'globalThis.Function',
    "globalThis['Function']",
  ]) {
    const code = `
      'use strict';
      function outer() {
        function helper() {}
        const local = () => 1;
        return ${access}('return typeof helper + ":" + typeof local')();
      }
    `;
    assert.equal(await checkBehavior(code, 'outer()'), code);
  }
  const saved = `
    const inspect = Function;
    function outer() { const helper = () => 1; return inspect('return typeof helper')(); }
  `;
  assert.equal(await checkBehavior(saved, 'outer()'), saved);
});

test('strict caller access and module references to Function still allow safe lifts', async () => {
  const strict = `
    'use strict';
    function outer(data) { function helper() { return 1; } return data.caller + helper(); }
  `;
  assert.deepEqual(topLevel(await checkBehavior(strict, 'outer({ caller: 2 })')), [
    'outer',
    'helper',
  ]);
  const moduleCode = `
    export function outer() {
      function helper() { return 1; }
      return helper() + Function('return 2')();
    }
  `;
  assert.deepEqual(topLevel(await extractFunctions(moduleCode, 'case.mjs')), ['outer', 'helper']);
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
  assert.deepEqual(topLevel(output), ['offset', 'outer', 'square']);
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
  assert.deepEqual(topLevel(output), ['one', 'two', 'three', 'four', 'probe']);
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
  assert.deepEqual(topLevel(output), ['factory', 'named', 'count', 'reassign']);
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
      assert.deepEqual(topLevel(output), ['factory', 'independent']);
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
  assert.deepEqual(topLevel(output), ['add', 'increment', 'result', 'run']);
  assert.ok(output.startsWith('"use strict"'));
});

test('a cyclic import can call an exported function before module evaluation', async (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'funkout-cycle-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const code = `
    import "./caller.mjs";
    export function run() {
      const helper = () => 42;
      return helper();
    }
  `;
  writeFileSync(
    path.join(cwd, 'caller.mjs'),
    'import { run } from "./entry.mjs"; console.log(run());',
  );
  for (const source of [code, await extractFunctions(code, 'entry.mjs')]) {
    writeFileSync(path.join(cwd, 'entry.mjs'), source);
    const result = spawnSync(process.execPath, ['entry.mjs'], {
      cwd,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '42');
  }
});

test('runtime re-exports can form cycles, but type-only imports cannot', async () => {
  const run = 'export function run() { const helper = () => 1; return helper(); }';
  const reexport = 'export * from "./caller"; ' + run;
  assert.equal(await extractFunctions(reexport), reexport);
  const types = 'import type { Foo } from "./types"; ' + run;
  assert.deepEqual(topLevel(await extractFunctions(types)), ['helper', 'run']);
  const unused = 'import "./dep"; export function f() { const unused = () => 1; }';
  assert.deepEqual(topLevel(await extractFunctions(unused)), ['unused', 'f']);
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
    assert.equal(await extractFunctions(code, 'input.js'), code);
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
  assert.equal(await extractFunctions(code), code);
});

function checkTypes(code, file) {
  const options = {
    allowJs: true,
    checkJs: true,
    strict: true,
    noLib: true,
    types: [],
  };
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram([file], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => (name === file ? source : undefined),
  });
  assert.deepEqual(
    program.getSemanticDiagnostics(source).map((d) => d.messageText),
    [],
  );
}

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
  assert.equal(output, code);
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
  assert.deepEqual(topLevel(output), ['readId', 'value', 'outer']);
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
  assert.equal(output, code);

  const literal =
    'const n = 42; function outer() { const helper = () => ({ n }); return helper(); }';
  assert.deepEqual(topLevel(await extractFunctions(literal)), ['helper', 'n', 'outer']);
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
  assert.equal(output, code);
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
  assert.deepEqual(topLevel(output, 'case.js'), ['outer', 'independent']);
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
  assert.deepEqual(topLevel(output, 'render.jsx'), ['render', 'increment']);
  assert.match(output, /function item\(x\)/);
});

test('keeps comments, identical text inside strings, and automatic semicolon boundaries', async () => {
  const output = await checkBehavior(
    `
    function outer() {
      const text = " function inner() { return 1; }"
      /* helper */ function inner() { return 1; } // trailing
      (function () {})()
      return text + inner()
    }
  `,
    'outer()',
  );
  assert.deepEqual(topLevel(output), ['outer', 'inner']);
  assert.match(output, /\/\* helper \*\//);
  assert.match(output, /\/\/ trailing/);
});

test('finds helpers inside TSX event handlers but keeps stateful callbacks local', async () => {
  const code = readFileSync(path.join(__dirname, '../samples/sample.tsx'), 'utf8');
  const output = await extractFunctions(code, 'sample.tsx');
  assert.deepEqual(topLevel(output, 'sample.tsx'), [
    'MathOperations',
    'makeHandler',
    'parseNumber',
  ]);
  assert.match(output, /export default function MathOperations/);
  assert.match(output, /onClick=\{add\}/);
  assert.match(output, /const add = /);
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
    assert.deepEqual(diagnostics, []);

    // Use real Preact elements and keep hook state between manual renders.
    const state = [];
    let hook = 0;
    const component = {};
    const alerts = [];
    runInNewContext(outputText, {
      exports: component,
      alert: (message) => alerts.push(message),
      require: () => ({
        default: require('preact/compat'),
        useState(initial) {
          const index = hook++;
          return [
            state[index] ?? initial,
            (value) => {
              state[index] = value;
            },
          ];
        },
      }),
    });
    function render() {
      hook = 0;
      return component.default().props.children.map((child) => child.props);
    }
    const [first, second] = render();
    first.oninput({ currentTarget: { value: '12' } });
    second.oninput({ currentTarget: { value: '3' } });
    const buttons = render().slice(2, 6);
    const results = buttons.map((button) => {
      button.onClick();
      return render()[6].children[1];
    });
    assert.deepEqual([...results], [15, 9, 36, 4]);
    second.oninput({ currentTarget: { value: '0' } });
    render()[5].onClick();
    assert.deepEqual(alerts, ['Cannot divide by zero.']);
  }
});

test('leaves files without helpers untouched and reports malformed input', async () => {
  for (const source of ['', '// comment only', 'export const square = x => x * x;']) {
    assert.equal(await extractFunctions(source), source);
  }
  await assert.rejects(extractFunctions('function broken( {', 'bad.ts'), /bad\.ts:1:/);
});
