import { expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { tempDir } from './tempDir';

function cli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [require.resolve('..'), ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function fixture() {
  const cwd = tempDir();
  fs.mkdirSync(path.join(cwd, 'samples'));
  return {
    cwd,
    run: (...args: string[]) => cli(cwd, '--sample', ...args),
  };
}

// Jest needs to know which tests to skip when the suite is registered.
function linkTest(kind: 'hard' | 'symbolic') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'funkout-link-'));
  const source = path.join(dir, 'source');
  const target = path.join(dir, 'target');
  try {
    if (kind === 'symbolic' && process.platform === 'win32') {
      fs.mkdirSync(source);
      fs.symlinkSync(source, target, 'junction');
    } else {
      fs.writeFileSync(source, '');
      if (kind === 'hard') fs.linkSync(source, target);
      else fs.symlinkSync(source, target);
    }
    return test;
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ['EPERM', 'ENOTSUP', 'ENOSYS'].includes(String(error.code))
    )
      return test.skip;
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('help and version work without an input file', () => {
  const { cwd } = fixture();
  const help = cli(cwd, '--help');
  expect(help).toMatchObject({ status: 0, stderr: '' });
  expect(help.stdout).toMatch(/--refactor/);
  const version = cli(cwd, '-v');
  expect(version).toMatchObject({ status: 0, stderr: '' });
  expect(version.stdout.trim()).toBe(require('../package.json').version);
});

test('the public CLI reads arbitrary paths and keeps snippet and refactor output separate', () => {
  const { cwd } = fixture();
  const file = path.join(cwd, 'my component.tsx');
  const code = 'export function App() { function value() { return 7; } return <p>{value()}</p>; }';
  fs.writeFileSync(file, code);

  const snippets = cli(cwd, file, '--json', '--format');
  expect(snippets).toMatchObject({ status: 0, stderr: '' });
  const list: string[] = JSON.parse(snippets.stdout);
  expect(list).toHaveLength(2);
  expect(list[0]).toMatch(/<p>\{value\(\)\}<\/p>/);

  const result = cli(cwd, '--refactor', file, '-o', 'out/App.tsx');
  expect(result).toMatchObject({ status: 0, stderr: '' });
  expect(result.stdout).toBe('');
  const generated = fs.readFileSync(path.join(cwd, 'out/App.tsx'), 'utf8');
  expect(generated).toMatch(/^export function App/m);
  expect(generated).toMatch(/^function value/m);
  expect(fs.readFileSync(file, 'utf8')).toBe(code);
});

test('both modes refuse to overwrite input and reject invalid arguments', () => {
  const { cwd } = fixture();
  const input = path.join(cwd, 'source.js');
  const source = 'function f() { function g() {} g(); }';
  fs.writeFileSync(input, source);
  for (const flags of [
    ['--output', './source.js'],
    ['--refactor', '-o', input],
    ['--output'],
    ['--json', '--refactor'],
    ['--check-js'],
    ['--unknown'],
  ]) {
    const result = cli(cwd, input, ...flags);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBeTruthy();
    expect(fs.readFileSync(input, 'utf8')).toBe(source);
  }
});

test('checked JavaScript keeps IIFE inference through CLI options and project settings', () => {
  const { cwd } = fixture();
  const code = 'function run() { return ((x) => x * 2)(3); }';
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src', 'app.js'), code);
  const run = (...args: string[]) => cli(cwd, '--refactor', 'src/app.js', ...args);
  fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{"compilerOptions":{"checkJs":false}}');
  expect(run().stdout).toMatch(/^const anonymousHelper1/);
  expect(run('--check-js')).toMatchObject({ status: 0, stdout: code, stderr: '' });
  fs.writeFileSync(path.join(cwd, 'base.json'), '{"compilerOptions":{"checkJs":true}}');
  fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{"extends":"./base.json"}');
  expect(run()).toMatchObject({ status: 0, stdout: code, stderr: '' });
  fs.writeFileSync(path.join(cwd, 'src', 'jsconfig.json'), '{"compilerOptions":{"checkJs":false}}');
  expect(run().stdout).toMatch(/^const anonymousHelper1/);
});

test('parser warnings stay out of JSON and invalid parsers fail even on an empty list', () => {
  const { cwd } = fixture();
  fs.writeFileSync(path.join(cwd, 'app.ts'), 'const id = (x: number) => x;');
  const result = cli(cwd, 'app.ts', '--json', '--format', '--parser', 'babel');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([expect.stringContaining('function id')]);
  expect(result.stderr).toMatch(/snippet 1 unformatted/);
  const invalid = cli(cwd, 'app.ts', '--format', '--kinds', 'getter', '--parser', 'typo');
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toMatch(/typo/);
});

test('CLI kind filters apply to both snippets and whole-file refactoring', () => {
  const { cwd } = fixture();
  const code = `
    function run(x) {
      function base() { return 1; }
      const twice = (n => n * 2);
      const extra = async () => 3;
      const offset = function (n) { return n + 4; };
      return offset(twice(x)) + base();
    }
  `;
  fs.writeFileSync(path.join(cwd, 'app.js'), code);
  const snippets = cli(
    cwd,
    'app.js',
    '--json',
    '--kinds',
    'expression',
    '--kinds',
    'arrow',
    '--exclude-kinds',
    'async',
  );
  expect(snippets).toMatchObject({ status: 0, stderr: '' });
  const snippetsList: string[] = JSON.parse(snippets.stdout);
  const names = snippetsList.map((text) => /^function (\w+)/.exec(text)?.[1]);
  expect(names).toStrictEqual(['twice', 'offset']);

  const result = cli(
    cwd,
    'app.js',
    '--refactor',
    '--kinds',
    'one-line',
    '--exclude-kinds',
    'declaration,async',
  );
  expect(result).toMatchObject({ status: 0, stderr: '' });
  expect(result.stdout).toMatch(/^const twice =/m);
  expect(result.stdout).toMatch(/^const offset =/m);
  expect(result.stdout).toMatch(/^  function base\(/m);
  expect(result.stdout).toMatch(/^  const extra =/m);
  expect(runInNewContext(result.stdout + '\nrun(3)')).toBe(11);

  const invalid = cli(cwd, 'app.js', '--kinds', 'arrrow', '-o', 'out.js');
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toMatch(/Unknown function kind "arrrow"/);
  expect(fs.existsSync(path.join(cwd, 'out.js'))).toBe(false);
});

test('the CLI creates nested output directories and leaves its input alone', () => {
  const { cwd, run } = fixture();
  const file = path.join('sub dir', 'nested.js');
  const input = path.join(cwd, 'samples', file);
  const output = path.join(cwd, 'generated', file);
  const source = 'function f(x) { function double(n) { return n * 2; } return double(x); }';
  fs.mkdirSync(path.dirname(input));
  fs.writeFileSync(input, source);
  const result = run(file);
  expect(result).toMatchObject({ status: 0, stderr: '' });
  expect(fs.readFileSync(input, 'utf8')).toBe(source);
  const generated = fs.readFileSync(output, 'utf8');
  expect(generated).toMatch(/^function double/m);
  expect(runInNewContext(generated + '\nf(3)')).toBe(6);
  fs.writeFileSync(output, 'stale output');
  expect(run(file).status).toBe(0);
  expect(fs.readFileSync(output, 'utf8')).toBe(generated);
});

test('invalid inputs fail without replacing an earlier result', () => {
  const { cwd, run } = fixture();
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
  ] as const) {
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(result.stderr).not.toMatch(/\n\s+at /);
  }
  expect(fs.readFileSync(output, 'utf8')).toBe('keep me');
});

test('duplicate lexical declarations fail before replacing existing output', () => {
  const { cwd } = fixture();
  const output = path.join(cwd, 'previous.js');
  fs.writeFileSync(output, 'keep me');
  for (const code of [
    'const answer = 1; const answer = 2;',
    'function bad(x = 1) { "use strict"; return x; }',
  ]) {
    fs.writeFileSync(path.join(cwd, 'source.js'), code);
    const result = cli(cwd, 'source.js', '--refactor', '-o', 'previous.js');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/source\.js:1:/);
    expect(fs.readFileSync(output, 'utf8')).toBe('keep me');
  }
});

linkTest('hard')('the CLI refuses a generated file linked back to its source', () => {
  const { cwd, run } = fixture();
  const input = path.join(cwd, 'samples', 'source.js');
  const code = 'function f() { function g() {} g(); }';
  fs.writeFileSync(input, code);
  fs.mkdirSync(path.join(cwd, 'generated'));
  fs.linkSync(input, path.join(cwd, 'generated', 'source.js'));
  const result = run('source.js');
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/link/);
  expect(fs.readFileSync(input, 'utf8')).toBe(code);
});

linkTest('symbolic')(
  'the CLI refuses an input link that resolves to the regular output file',
  () => {
    const { cwd, run } = fixture();
    const file = path.join('sub', 'source.js');
    const input = path.join(cwd, 'samples', file);
    const output = path.join(cwd, 'generated', file);
    const code = 'function f() { function g() {} g(); }';
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, code);
    // Directory junctions don't require the Windows file symlink privilege.
    if (process.platform === 'win32') {
      fs.symlinkSync(path.dirname(output), path.dirname(input), 'junction');
    } else {
      fs.mkdirSync(path.dirname(input));
      fs.symlinkSync(output, input);
    }
    const result = run(file);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/same file/);
    expect(fs.readFileSync(input, 'utf8')).toBe(code);
  },
);

test('the TypeScript example keeps its exports and runs after refactoring', () => {
  const result = cli(path.join(__dirname, '..'), '--refactor', 'samples/simple_sample.ts');
  expect(result).toMatchObject({ status: 0, stderr: '' });
  expect(result.stdout).toMatch(/^function initial\(/m);
  const api: Partial<typeof import('../samples/simple_sample')> = {};
  runInNewContext(ts.transpile(result.stdout, { module: ts.ModuleKind.CommonJS }), {
    exports: api,
  });
  expect(api.initials?.('  ada', 'lovelace')).toBe('AL');
});
