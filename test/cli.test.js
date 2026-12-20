const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function cli(cwd, ...args) {
  return spawnSync(process.execPath, [require.resolve('..'), ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'funkoutjs-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'samples'));
  return {
    cwd,
    run: (...args) => cli(cwd, '--sample', ...args),
  };
}

test('help and version work without an input file', (t) => {
  const { cwd } = fixture(t);
  const help = cli(cwd, '--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--refactor/);
  const version = cli(cwd, '-v');
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), require('../package.json').version);
});

test('the public CLI reads arbitrary paths and keeps snippet and refactor output separate', (t) => {
  const { cwd } = fixture(t);
  const file = path.join(cwd, 'my component.tsx');
  const code = 'export function App() { function value() { return 7; } return <p>{value()}</p>; }';
  fs.writeFileSync(file, code);

  const snippets = cli(cwd, file, '--json', '--format');
  assert.equal(snippets.status, 0, snippets.stderr);
  const list = JSON.parse(snippets.stdout);
  assert.equal(list.length, 2);
  assert.match(list[0], /<p>\{value\(\)\}<\/p>/);

  const result = cli(cwd, '--refactor', file, '-o', 'out/App.tsx');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const generated = fs.readFileSync(path.join(cwd, 'out/App.tsx'), 'utf8');
  assert.match(generated, /^export function App/m);
  assert.match(generated, /^function value/m);
  assert.equal(fs.readFileSync(file, 'utf8'), code);
});

test('both modes refuse to overwrite input and reject invalid arguments', (t) => {
  const { cwd } = fixture(t);
  const input = path.join(cwd, 'source.js');
  const source = 'function f() { function g() {} g(); }';
  fs.writeFileSync(input, source);
  for (const flags of [
    ['--output', './source.js'],
    ['--refactor', '-o', input],
    ['--output'],
    ['--json', '--refactor'],
    ['--unknown'],
  ]) {
    const result = cli(cwd, input, ...flags);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
    assert.equal(fs.readFileSync(input, 'utf8'), source);
  }
});

test('the CLI creates nested output directories and leaves its input alone', (t) => {
  const { cwd, run } = fixture(t);
  const file = path.join('sub dir', 'nested.js');
  const input = path.join(cwd, 'samples', file);
  const output = path.join(cwd, 'generated', file);
  const source = 'function f(x) { function double(n) { return n * 2; } return double(x); }';
  fs.mkdirSync(path.dirname(input));
  fs.writeFileSync(input, source);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(input, 'utf8'), source);
  const generated = fs.readFileSync(output, 'utf8');
  assert.match(generated, /^function double/m);
  assert.equal(runInNewContext(generated + '\nf(3)'), 6);
  fs.writeFileSync(output, 'stale output');
  assert.equal(run(file).status, 0);
  assert.equal(fs.readFileSync(output, 'utf8'), generated);
});

test('invalid inputs fail without replacing an earlier result', (t) => {
  const { cwd, run } = fixture(t);
  const output = path.join(cwd, 'generated', 'broken.ts');
  fs.mkdirSync(path.dirname(output));
  fs.writeFileSync(output, 'keep me');
  fs.writeFileSync(path.join(cwd, 'samples', 'broken.ts'), 'function broken( {');
  fs.writeFileSync(path.join(cwd, 'samples', 'notes.txt'), 'not a source file');
  for (const [args, message] of [
    [[], /Usage: funkout/],
    [['missing.js'], /ENOENT/],
    [['broken.ts'], /broken\.ts:1:/],
    [['../samples/broken.ts'], /relative path/],
    [[output], /relative path/],
    [['notes.txt'], /JavaScript or TypeScript/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
  assert.equal(fs.readFileSync(output, 'utf8'), 'keep me');
});

test('the CLI refuses a generated file linked back to its source', (t) => {
  const { cwd, run } = fixture(t);
  const input = path.join(cwd, 'samples', 'source.js');
  const code = 'function f() { function g() {} g(); }';
  fs.writeFileSync(input, code);
  fs.mkdirSync(path.join(cwd, 'generated'));
  try {
    fs.linkSync(input, path.join(cwd, 'generated', 'source.js'));
  } catch (error) {
    if (['EPERM', 'ENOTSUP', 'ENOSYS'].includes(error.code)) {
      return t.skip('This filesystem does not permit hard links');
    }
    throw error;
  }
  const result = run('source.js');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /link/);
  assert.equal(fs.readFileSync(input, 'utf8'), code);
});

test('the CLI refuses an input link that resolves to the regular output file', (t) => {
  const { cwd, run } = fixture(t);
  const file = path.join('sub', 'source.js');
  const input = path.join(cwd, 'samples', file);
  const output = path.join(cwd, 'generated', file);
  const code = 'function f() { function g() {} g(); }';
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, code);
  try {
    // Directory junctions don't require the Windows file symlink privilege.
    if (process.platform === 'win32') {
      fs.symlinkSync(path.dirname(output), path.dirname(input), 'junction');
    } else {
      fs.mkdirSync(path.dirname(input));
      fs.symlinkSync(output, input);
    }
  } catch (error) {
    if (['EPERM', 'ENOTSUP', 'ENOSYS'].includes(error.code)) {
      return t.skip('This filesystem does not permit symbolic links');
    }
    throw error;
  }
  const result = run(file);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /same file/);
  assert.equal(fs.readFileSync(input, 'utf8'), code);
});

test('the TypeScript example keeps its exports and runs after refactoring', () => {
  const result = cli(path.join(__dirname, '..'), '--refactor', 'samples/simple_sample.ts');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^function initial\(/m);
  const api = {};
  runInNewContext(ts.transpile(result.stdout, { module: ts.ModuleKind.CommonJS }), {
    exports: api,
  });
  assert.equal(api.initials('  ada', 'lovelace'), 'AL');
});
