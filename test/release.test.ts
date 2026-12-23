import { expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './tempDir';

// Use Git for Windows' Bash instead of the Windows Subsystem for Linux launcher.
const bash =
  process.platform === 'win32'
    ? path.resolve(
        execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(),
        '../../../bin/bash.exe',
      )
    : 'bash';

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

  const release = (sha: string, outputFile: string, recoverVersion = '') =>
    execFileSync(bash, [path.resolve(__dirname, '../scripts/release.sh')], {
      cwd,
      stdio: 'pipe',
      timeout: 60_000,
      env: {
        ...env,
        npm_config_offline: 'true',
        GITHUB_REF: recoverVersion ? 'refs/heads/develop' : 'refs/heads/master',
        GITHUB_OUTPUT: outputFile,
        RELEASE_SHA: sha,
        RECOVER_VERSION: recoverVersion,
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

  // The Git push succeeded, but the runner stopped before the GitHub upload.
  // Recovery must rebuild the tagged package without moving any refs.
  const next = published('rev-parse', 'develop');
  const refs = published('show-ref');
  const recovery = path.join(dir, 'recovery');
  expect(() => release(next, recovery, 'bad')).toThrow(/X.Y.Z format/);
  expect(() => release(next, recovery, '2.3.8')).toThrow(/annotated tag/);
  writeFileSync(path.join(cwd, 'release-test-2.3.9.tgz'), '');
  writeFileSync(path.join(cwd, 'tested-version.json'), '');
  release(next, recovery, '2.3.9');
  expect(readFileSync(recovery, 'utf8')).toBe(readFileSync(output, 'utf8'));
  expect(JSON.parse(readFileSync(path.join(cwd, 'tested-version.json'), 'utf8'))).toBe('2.3.9');
  expect(statSync(path.join(cwd, 'release-test-2.3.9.tgz')).size).toBeGreaterThan(0);
  expect(git('rev-parse', 'HEAD')).toBe(next);
  expect(published('show-ref')).toBe(refs);

  // A release branch may have already published the tree merged into master.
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

  git('tag', '-a', 'v9.9.9', '-m', 'Unrelated tag');
  git('switch', '--detach', next);
  expect(() => release(next, recovery, '9.9.9')).toThrow(/outside develop history/);
}, 60_000);

test('publication only fills missing GitHub releases or archives during recovery', () => {
  const cwd = tempDir();
  const tag = 'v2.3.9';
  const archive = 'release-test-2.3.9.tgz';
  const contents = 'tested package';
  writeFileSync(path.join(cwd, archive), contents);
  // Mock the GitHub CLI in the same shell so this test never contacts GitHub.
  const fixture = `
    gh() {
      if [[ $1 == api ]]; then
        echo "$PAGES"
        return "$API_STATUS"
      fi
      echo "$*"
    }
    source "$1"
  `;
  const publish = (releases: unknown[], status = 0, recoverVersion = '2.3.9') =>
    execFileSync(
      bash,
      ['-c', fixture, 'fixture', path.resolve(__dirname, '../scripts/publish.sh')],
      {
        cwd,
        encoding: 'utf8',
        stdio: 'pipe',
        env: {
          ...process.env,
          TAG: tag,
          ARCHIVE: archive,
          RECOVER_VERSION: recoverVersion,
          PAGES: JSON.stringify([[{ tag_name: 'v1.0.0' }], releases]),
          API_STATUS: String(status),
        },
      },
    ).trim();
  const release = { tag_name: tag, assets: [] };
  const digest = 'sha256:' + createHash('sha256').update(contents).digest('hex');
  const asset = { name: archive, state: 'uploaded', size: contents.length, digest };
  const create = `release create ${tag} ${archive} --verify-tag --title ${tag} --generate-notes`;
  expect(publish([], 1, '')).toBe(create);
  expect(publish([])).toBe(create);
  expect(publish([release])).toBe(`release upload ${tag} ${archive}`);
  expect(publish([{ ...release, assets: [asset] }])).toBe(`${tag} already has ${archive}`);
  expect(() => publish([{ ...release, draft: true }])).toThrow(/Inspect/);
  expect(() => publish([{ ...release, prerelease: true }])).toThrow(/Inspect/);
  expect(() => publish([{ ...release, assets: [{ ...asset, state: 'starter' }] }])).toThrow(
    /Inspect/,
  );
  expect(() => publish([{ ...release, assets: [{ ...asset, digest: 'sha256:bad' }] }])).toThrow(
    /Inspect/,
  );
  expect(() => publish([], 1)).toThrow();
});
