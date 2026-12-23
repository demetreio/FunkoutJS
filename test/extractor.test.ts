import { expect, test } from '@jest/globals';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import {
  type ExtractOptions,
  extractFunctions,
  extractFunctionsFromCode,
  extractFunctionsFromSourceFile,
  extractAndFormat,
  formatFunctions,
} from '../src';

const sample = `
function outer(x) {
  function innerA() { function deep() { return 1; } return deep(); }
  const arrowVar = (n: number) => { function inArrow() {} return n + 1; };
  const obj = { m() { function inMethod() {} }, p: (q: number) => q * q };
  return function returned(z: number) { return z + x; };
}
const topArrow = (a: number) => (b: number) => a + b;
`;

test('extracts declarations, arrows, methods and returned functions once in source order', () => {
  const snippets = extractFunctionsFromCode(sample, { dedupe: true });
  expect(snippets.map((s) => /^function (\w+)/.exec(s)?.[1])).toStrictEqual([
    'outer',
    'innerA',
    'deep',
    'arrowVar',
    'inArrow',
    'm',
    'inMethod',
    'p',
    'returned',
    'topArrow',
    'anonymousArrow',
  ]);
  expect(snippets[0]).not.toMatch(/function innerA/);
  expect(snippets[1]).toMatch(/return deep\(\)/);
  expect(snippets[1]).not.toMatch(/function deep/);
});

test('formats snippets individually on request', async () => {
  const raw = extractFunctionsFromCode(sample);
  expect(await extractAndFormat(sample)).toStrictEqual(raw);
  const pretty = await extractAndFormat(sample, { format: true });
  expect(pretty).toStrictEqual(await formatFunctions(raw));
  expect(pretty[0]).toMatch(/^function outer\(x\) \{\n/);
});

test('formatting preserves tagged template data', async () => {
  const [render] = await extractAndFormat('function render(css){return css`.item{color:red}`}', {
    format: true,
  });
  expect(runInNewContext(`(${render})(String.raw)`)).toBe('.item{color:red}');
});

test('disabling deduplication retains the versions with nested declarations', () => {
  const code = 'function outer(){function inner(){} inner()}';
  const [clean, original, inner] = extractFunctionsFromCode(code, { dedupe: false });
  expect(extractFunctionsFromCode(code)).toStrictEqual([clean, inner]);
  expect(original).toMatch(/function inner/);
});

test('removing a declaration never turns a later string into a directive', async () => {
  const code = 'function outer(a = 1) { "existing"; function inner() {} "use strict"; return a; }';
  for (const format of [false, true]) {
    const [clean, original, inner] = await extractAndFormat(code, { format, dedupe: false });
    expect(clean).not.toContain('function inner');
    expect(original).toContain('function inner');
    expect(inner).toMatch(/^function inner/);
    expect(runInNewContext(`(${clean})()`)).toBe(1);
  }
});

test('named expressions keep private self-references but prefer the binding when unused', () => {
  const [factorial, identity, shadowed] = extractFunctionsFromCode(`
    const factorial = (function recur(n) { return n ? n * recur(n - 1) : 1; });
    const identity = function self() { return { self }; };
    const shadowed = function other(other) { return other; };
  `);
  expect(runInNewContext(`(${factorial})(4)`)).toBe(24);
  expect(runInNewContext(`const fn = ${identity}; fn().self === fn`)).toBe(true);
  expect(shadowed).toMatch(/^function shadowed\(/);
});

test('preserves accessors, async generators and generic types', () => {
  const snippets = extractFunctionsFromCode(`
    class Store {
      get size() { return 1; }
      set size(n: number) {}
      async *items<T>(value: T) { yield value; }
    }
    [1].map(n => n * 2);
  `);
  expect(snippets).toHaveLength(4);
  expect(snippets[0]).toMatch(/function size\(\)/);
  expect(snippets[1]).toMatch(/function size\(n: number\)/);
  expect(snippets[2]).toMatch(/^async function\*\s*items<T>\(value: T\)/);
  expect(snippets[3]).toMatch(/function map_arg0\(n\)/);
});

test('source file adapters preserve JSX and expose nested callbacks', () => {
  const text = 'export const App = () => <button onClick={() => 1}>OK</button>';
  const source = ts.createSourceFile('App.tsx', text, ts.ScriptTarget.Latest);
  const snippets = extractFunctionsFromSourceFile(source);
  expect(snippets).toHaveLength(2);
  expect(snippets[0]).toMatch(/OK<\/button>/);
  expect(
    extractFunctionsFromSourceFile({
      getFullText: () => text,
      getFilePath: () => '/src/App.tsx',
    }),
  ).toStrictEqual(snippets);
});

test('a snippet inside a string is never mistaken for a declaration', () => {
  const code = 'function outer(){const s = " function f() {}"; function f() {} return s}';
  const [outer, f] = extractFunctionsFromCode(code);
  expect(outer).toMatch(/" function f\(\) \{\}"/);
  expect(f).toMatch(/^function f\(/);
});

test('a reserved property name produces a valid standalone function', () => {
  const [snippet] = extractFunctionsFromCode('const api = { default() { return 1; } };');
  expect(snippet).toMatch(/^function _default\(/);
  expect(() => new Function(snippet)).not.toThrow();
});

test('pasted anonymous functions and one-line arrows produce runnable snippets', async () => {
  for (const code of [
    'function (x) { return x * 2; };',
    '(function (x) { return x * 2; })',
    'x => x * 2',
  ]) {
    const snippets = extractFunctionsFromCode(code, { kinds: ['anonymous', 'one-line'] });
    expect(snippets).toHaveLength(1);
    expect(runInNewContext(`(${snippets[0]})(6)`)).toBe(12);
  }
  const [object] = extractFunctionsFromCode('const point = ((x) => ({ x, y: x + 1 }));');
  expect(object).toMatch(/^function point\(x\)/);
  expect(runInNewContext(`(${object})(4).y`)).toBe(5);
  const [asyncGenerator] = extractFunctionsFromCode('async function* (x) { yield x; }');
  expect(asyncGenerator).toMatch(/^async function\* anonymousFunc/);
  await expect(extractFunctions('function (x) { return x; }')).rejects.toThrow(SyntaxError);
  expect(() => extractFunctionsFromCode('function (x) {')).toThrow(SyntaxError);
});

test('a trailing comment after a semicolon does not break anonymous snippets', () => {
  for (const suffix of ['; // note', '; /* note */', ' /* keep */ ; // end']) {
    const [snippet] = extractFunctionsFromCode(`function (x) { return x; }${suffix}`);
    expect(runInNewContext(`(${snippet})(7)`)).toBe(7);
  }
  const [generator] = extractFunctionsFromCode('async function* (x) { yield x; }; // note');
  expect(generator).toMatch(/^async function\* anonymousFunc/);
});

test('anonymous snippets allow comments and report the original line and column', () => {
  const [commented] = extractFunctionsFromCode(
    '// description\nfunction /* note */ (x) { return x; };',
  );
  expect(runInNewContext(`(${commented})(8)`)).toBe(8);
  const [generator] = extractFunctionsFromCode(
    '/* doc */ async /* note */ function /* name */ * /* type */ <T>(x: T) { yield x; }',
  );
  expect(generator).toMatch(/^async .*function\* .*anonymousFunc<T>/);
  const broken = 'function (x) {';
  for (const [prefix, line] of [
    ['', 1],
    ['// description\n', 2],
  ] as const) {
    expect(() => extractFunctionsFromCode(prefix + broken)).toThrow(
      `input.ts:${line}:${broken.length + 1} `,
    );
  }
});

test('anonymous callbacks, IIFEs and returned functions are distinct, even on one line', () => {
  const code = [
    'export default function () { return function (x) { return x; }; }',
    '[1].map(((n) => n + 1));',
    'new Promise(function (resolve) { resolve(2); });',
    '(function () { return 3; })();',
    '(() => 4)();',
    'const named = function internal() { return 5; };',
  ].join(' ');
  const names = (options: ExtractOptions) =>
    extractFunctionsFromCode(code, options).map((text) => /^function (\w+)/.exec(text)?.[1]);
  expect(names({ kinds: ['callback'] })).toStrictEqual(['map_arg0', 'Promise_arg0']);
  expect(names({ kinds: ['iife'] })).toStrictEqual(['anonymousFunc', 'anonymousArrow']);
  expect(names({ kinds: ['anonymous'], excludeKinds: ['callback', 'iife'] })).toStrictEqual([
    'anonymousDecl',
    'anonymousFunc',
  ]);
  expect(names({ excludeKinds: ['anonymous'] })).toStrictEqual(['named']);
  expect(names({ kinds: [] })).toStrictEqual([]);
});

test('snippet filters preserve unselected declarations and still visit their children', async () => {
  const code = `
    async function outer() {
      function inner(n) { return n * 2; }
      return inner(2);
    }
  `;
  const outer = extractFunctionsFromCode(code, { kinds: ['async'], dedupe: false });
  expect(outer).toHaveLength(1);
  expect(outer[0]).toMatch(/function inner/);
  const source = ts.createSourceFile('code.ts', code, ts.ScriptTarget.Latest);
  const inner = extractFunctionsFromSourceFile(source, { kinds: ['one-line'] });
  expect(inner).toHaveLength(1);
  expect(inner[0]).toMatch(/^function inner/);
  expect(await extractAndFormat(code, { excludeKinds: ['async'], format: true })).toStrictEqual(
    await formatFunctions(inner),
  );
});

test('methods, accessors and generators can be selected separately', () => {
  const code = 'class Store { get size(){return 1} set size(n){} reset(){} *items(){yield 1} }';
  for (const [kind, pattern] of [
    ['getter', /^function size\(\)/],
    ['setter', /^function size\(n\)/],
    ['method', /^function reset\(\)/],
    ['generator', /^function\* items\(\)/],
  ] as const) {
    const snippets = extractFunctionsFromCode(code, {
      kinds: [kind],
      excludeKinds: kind === 'method' ? ['generator'] : [],
    });
    expect(snippets).toHaveLength(1);
    expect(snippets[0]).toMatch(pattern);
  }
});

test('invalid selectors fail before returning partial results', async () => {
  expect(() =>
    // @ts-expect-error JavaScript callers may supply a string instead of an array.
    extractFunctionsFromCode('', { kinds: 'arrow' }),
  ).toThrow(/array of function kinds/i);
  expect(() =>
    // @ts-expect-error Validate unknown kinds at runtime and in the public types.
    extractFunctionsFromCode(sample, { kinds: ['arrow', 'typo'] }),
  ).toThrow(/Unknown function kind "typo"/);
  await expect(
    // @ts-expect-error Unknown exclusions must also fail.
    extractFunctions('', { excludeKinds: ['typo'] }),
  ).rejects.toThrow(/Unknown function kind "typo"/);
});
