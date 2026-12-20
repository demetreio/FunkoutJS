#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "Release stopped: $*" >&2
  exit 1
}

snapshot=$(node -p "require('./package.json').version")
[[ $snapshot =~ ^([0-9]+\.[0-9]+\.)([0-9]+)-SNAPSHOT$ ]] || fail "expected X.Y.Z-SNAPSHOT, got $snapshot"
release=${snapshot%-SNAPSHOT}
next="${BASH_REMATCH[1]}$((10#${BASH_REMATCH[2]} + 1))-SNAPSHOT"
tag="v$release"
branch="release/$release"

[[ $GITHUB_REF == "refs/heads/$branch" || $GITHUB_REF == refs/heads/develop ]] ||
  fail "expected $branch or a manual run on develop"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" && $(git rev-parse origin/develop) == "$GITHUB_SHA" ]] ||
  fail "the requested commit must be the current tip of develop"
if git show-ref --verify --quiet "refs/tags/$tag"; then
  fail "$tag already exists"
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git switch -c release-work "$GITHUB_SHA"
npm version "$release" --no-git-tag-version --ignore-scripts
npm ci --ignore-scripts
npm test
archive=$(npm pack --ignore-scripts --silent)
git commit -m "Release $release" -- package.json package-lock.json
stable=$(git rev-parse HEAD)
git tag -a "$tag" -m "Release $release"

npm version "$next" --no-git-tag-version --ignore-scripts
git commit -m "Start $next" -- package.json package-lock.json
git switch develop
git merge --no-ff release-work -m "Merge $tag and start $next"

# A concurrent change to develop or a conflicting tag rejects the entire push.
git push --atomic origin "develop:refs/heads/develop" "$stable:refs/heads/$branch" "refs/tags/$tag"
printf 'tag=%s\narchive=%s\n' "$tag" "$archive" >> "$GITHUB_OUTPUT"
