#!/usr/bin/env bash
set -euo pipefail

# Exercise the real versioning and atomic push against a disposable local remote.
root=$PWD
tmp=$(mktemp -d "${TMPDIR:-/tmp}/funkout-release.XXXXXXXX")
trap 'cd "$root" && rm -rf -- "$tmp"' EXIT
git init -q --bare "$tmp/remote.git"
git init -q -b master "$tmp/work"
cd "$tmp/work"
git config user.name "Release test"
git config user.email "test@example.invalid"
git remote add origin "$tmp/remote.git"
git commit -qm "Initial commit" --allow-empty
git switch -qc develop

export npm_config_offline=true
cat > package.json <<'JSON'
{
  "name": "release-test",
  "version": "2.3.9-SNAPSHOT",
  "scripts": { "test": "node -e \"require('node:assert').equal(process.env.npm_package_version, '2.3.9')\"" }
}
JSON
npm install --package-lock-only --ignore-scripts
git add package.json package-lock.json
git commit -qm "Prepare release"
git switch -q master
git merge -q --no-ff develop -m "Merge develop"
git push -q origin master develop

export GITHUB_REF=refs/heads/master GITHUB_OUTPUT="$tmp/output"
RELEASE_SHA=$(git rev-parse HEAD)
export RELEASE_SHA
bash "$root/scripts/release.sh"
git fetch -q origin
git merge-base --is-ancestor origin/master origin/develop
[[ $(git rev-parse origin/master) == "$(git rev-parse 'v2.3.9^{commit}')" ]]
grep -Fxq 'tag=v2.3.9' "$GITHUB_OUTPUT"
grep -Fxq 'archive=release-test-2.3.9.tgz' "$GITHUB_OUTPUT"
test -s release-test-2.3.9.tgz

check_version() {
  git switch -q --detach "$1"
  node -e "
    const assert = require('node:assert/strict');
    const lock = require('./package-lock.json');
    assert.equal(require('./package.json').version, process.argv[1]);
    assert.equal(lock.version, process.argv[1]);
    assert.equal(lock.packages[''].version, process.argv[1]);
  " "$2"
}
check_version origin/master 2.3.9
check_version origin/develop 2.3.10-SNAPSHOT
