const assert = require('node:assert/strict');
const { test } = require('node:test');
const ts = require('typescript');
const {
  extractFunctionsFromCode,
  extractFunctionsFromSourceFile,
  extractAndFormat,
  formatFunctions,
} = require('..');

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
  assert.deepEqual(
    snippets.map((s) => /^function (\w+)/.exec(s)[1]),
    [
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
    ],
  );
  assert.doesNotMatch(snippets[0], /function innerA/);
  assert.match(snippets[1], /return deep\(\)/);
  assert.doesNotMatch(snippets[1], /function deep/);
});

test('formats snippets individually on request', async () => {
  const raw = extractFunctionsFromCode(sample);
  assert.deepEqual(await extractAndFormat(sample), raw);
  const pretty = await extractAndFormat(sample, { format: true });
  assert.deepEqual(pretty, await formatFunctions(raw));
  assert.match(pretty[0], /^function outer\(x\) \{\n/);
});

test('disabling deduplication retains the versions with nested declarations', () => {
  const code = 'function outer(){function inner(){} inner()}';
  const [clean, original, inner] = extractFunctionsFromCode(code, { dedupe: false });
  assert.deepEqual(extractFunctionsFromCode(code), [clean, inner]);
  assert.match(original, /function inner/);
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
  assert.equal(snippets.length, 4);
  assert.match(snippets[0], /function size\(\)/);
  assert.match(snippets[1], /function size\(n: number\)/);
  assert.match(snippets[2], /^async function\*\s*items<T>\(value: T\)/);
  assert.match(snippets[3], /function map_arg0\(n\)/);
});

test('source file adapters preserve JSX and expose nested callbacks', () => {
  const text = 'export const App = () => <button onClick={() => 1}>OK</button>';
  const source = ts.createSourceFile('App.tsx', text, ts.ScriptTarget.Latest);
  const snippets = extractFunctionsFromSourceFile(source);
  assert.equal(snippets.length, 2);
  assert.match(snippets[0], /OK<\/button>/);
  assert.deepEqual(
    extractFunctionsFromSourceFile({
      getFullText: () => text,
      getFilePath: () => '/src/App.tsx',
    }),
    snippets,
  );
});

test('a snippet inside a string is never mistaken for a declaration', () => {
  const code = 'function outer(){const s = " function f() {}"; function f() {} return s}';
  const [outer, f] = extractFunctionsFromCode(code);
  assert.match(outer, /" function f\(\) \{\}"/);
  assert.match(f, /^function f\(/);
});

test('a reserved property name produces a valid standalone function', () => {
  const [snippet] = extractFunctionsFromCode('const api = { default() { return 1; } };');
  assert.match(snippet, /^function _default\(/);
  assert.doesNotThrow(() => new Function(snippet));
});
