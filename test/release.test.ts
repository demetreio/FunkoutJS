import { expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './tempDir';

test('a develop merge tags the tested version on master and advances the snapshot', () => {
  const dir = tempDir();
  const remote = path.join(dir, 'remote.git');
  const cwd = path.join(dir, 'work');
  const output = path.join(dir, 'output');
  // A Git hook can set GIT_DIR and GIT_INDEX_FILE to the developer's checkout.
  // Keep the fixture independent of those paths, signing keys and URL rewrites.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );
  env.GIT_CONFIG_GLOBAL = path.join(dir, 'gitconfig');
  env.GIT_CONFIG_NOSYSTEM = '1';
  const run = (directory: string, ...args: string[]) =>
    execFileSync('git', args, { cwd: directory, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args: string[]) => run(cwd, ...args);
  const published = (...args: string[]) => run(remote, ...args);

  run(dir, 'init', '--bare', remote);
  run(dir, 'init', '-b', 'master', cwd);
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'test@example.invalid');
  git('remote', 'add', 'origin', remote);
  git('commit', '--allow-empty', '-m', 'Initial commit');
  git('switch', '-c', 'develop');

  // The release script runs npm test in this dependency-free fixture.
  const pkg = { name: 'release-test', version: '2.3.9-SNAPSHOT' };
  const scripts = { test: 'npm pkg get version > tested-version.json' };
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ ...pkg, scripts }));
  writeFileSync(
    path.join(cwd, 'package-lock.json'),
    JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { '': pkg } }),
  );
  git('add', 'package.json', 'package-lock.json');
  git('commit', '-m', 'Prepare release');
  const develop = git('rev-parse', 'HEAD');
  git('switch', 'master');
  git('merge', '--no-ff', 'develop', '-m', 'Merge develop');
  git('push', 'origin', 'master', 'develop');
  const merge = git('rev-parse', 'HEAD');

  // Use Git for Windows' Bash instead of the Windows Subsystem for Linux launcher.
  const bash =
    process.platform === 'win32'
      ? path.resolve(git('--exec-path'), '../../../bin/bash.exe')
      : 'bash';
  const release = (sha: string, outputFile: string) =>
    execFileSync(bash, [path.resolve(__dirname, '../scripts/release.sh')], {
      cwd,
      stdio: 'pipe',
      timeout: 60_000,
      env: {
        ...env,
        npm_config_offline: 'true',
        GITHUB_REF: 'refs/heads/master',
        GITHUB_OUTPUT: outputFile,
        RELEASE_SHA: sha,
      },
    });

  release(merge, output);
  expect(JSON.parse(readFileSync(path.join(cwd, 'tested-version.json'), 'utf8'))).toBe('2.3.9');
  expect(readFileSync(output, 'utf8').trim().split(/\r?\n/)).toEqual([
    'tag=v2.3.9',
    'archive=release-test-2.3.9.tgz',
  ]);
  expect(statSync(path.join(cwd, 'release-test-2.3.9.tgz')).size).toBeGreaterThan(0);

  const stable = published('rev-parse', 'master');
  expect(published('rev-parse', 'master^')).toBe(merge);
  expect(published('rev-parse', 'v2.3.9^{commit}')).toBe(stable);
  expect(published('rev-parse', 'develop^1')).toBe(develop);
  expect(published('rev-parse', 'develop^2')).toBe(stable);
  for (const [branch, version] of [
    ['master', '2.3.9'],
    ['develop', '2.3.10-SNAPSHOT'],
  ]) {
    const manifest = JSON.parse(published('show', `${branch}:package.json`));
    const lock = JSON.parse(published('show', `${branch}:package-lock.json`));
    expect(manifest.version).toBe(version);
    expect(lock.version).toBe(version);
    expect(lock.packages[''].version).toBe(version);
  }

  // A release branch may have already published the tree merged into master.
  const next = published('rev-parse', 'develop');
  git('switch', '--detach', stable);
  git('commit', '--allow-empty', '-m', 'Sync published tree to master');
  const sync = git('rev-parse', 'HEAD');
  git('push', 'origin', 'HEAD:master');
  writeFileSync(output, '');
  release(sync, output);
  expect(readFileSync(output, 'utf8')).toBe('');
  expect(published('rev-parse', 'master')).toBe(sync);
  expect(published('rev-parse', 'develop')).toBe(next);
  expect(published('tag', '--list')).toBe('v2.3.9');

  writeFileSync(path.join(cwd, 'changed.txt'), 'different tree');
  git('add', 'changed.txt');
  git('commit', '-m', 'Change the contents without changing the version');
  const changed = git('rev-parse', 'HEAD');
  expect(() => release(changed, output)).toThrow(/expected X.Y.Z-SNAPSHOT/);
}, 60_000);
