#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "Release stopped: $*" >&2
  exit 1
}

test_and_pack() {
  npm ci --ignore-scripts
  npm test
  archive=$(npm pack --ignore-scripts --silent)
}

[[ $(git rev-parse HEAD) == "$RELEASE_SHA" ]] || fail "unexpected checkout"

# Publication can fail after the atomic Git push. Rebuild only a stable
# version commit already merged into the trusted develop checkout.
if [[ -n ${RECOVER_VERSION:-} ]]; then
  release=$RECOVER_VERSION
  unset RECOVER_VERSION
  [[ $GITHUB_REF == refs/heads/develop && $release =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    fail "recover from develop with a version in X.Y.Z format"
  tag="v$release"
  ref="refs/tags/$tag"
  [[ $(git cat-file -t "$ref") == tag ]] || fail "expected an annotated tag $tag"
  stable=$(git rev-parse --verify "$ref^{commit}")
  git merge-base --is-ancestor "$stable" "$RELEASE_SHA" || fail "$tag is outside develop history"
  git diff --quiet "$stable^" "$stable" -- . ':!package.json' ':!package-lock.json' ||
    fail "$tag includes changes beyond a version bump"
  parent=$(git show "$stable^:package.json" | node -p "JSON.parse(require('fs').readFileSync(0)).version")
  [[ $parent == "$release-SNAPSHOT" ]] || fail "unexpected parent version $parent"

  git switch --detach "$stable"
  [[ $(node -p "require('./package.json').version") == "$release" ]] || fail "version does not match $tag"
  test_and_pack
  # Use develop's publisher even when the tag predates it.
  git switch --detach "$RELEASE_SHA"
  printf 'tag=%s\narchive=%s\n' "$tag" "$archive" >> "$GITHUB_OUTPUT"
  exit 0
fi

snapshot=$(node -p "require('./package.json').version")

# A release branch may have published this exact tree before the PR closed.
# Leave the outputs empty so the workflow skips publishing a second time.
if [[ $GITHUB_REF == refs/heads/master && $snapshot =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
  git show-ref --verify --quiet "refs/tags/v$snapshot" &&
  git merge-base --is-ancestor "refs/tags/v$snapshot" HEAD &&
  [[ $(git rev-parse "refs/tags/v$snapshot^{tree}") == "$(git rev-parse 'HEAD^{tree}')" ]]; then
  echo "master already matches v$snapshot"
  exit 0
fi

[[ $snapshot =~ ^([0-9]+\.[0-9]+\.)([0-9]+)-SNAPSHOT$ ]] || fail "expected X.Y.Z-SNAPSHOT, got $snapshot"
release=${snapshot%-SNAPSHOT}
next="${BASH_REMATCH[1]}$((10#${BASH_REMATCH[2]} + 1))-SNAPSHOT"
tag="v$release"
develop=$(git rev-parse origin/develop)

case "$GITHUB_REF" in
  refs/heads/master)
    target=master
    [[ $(git rev-parse origin/master) == "$RELEASE_SHA" ]] || fail "master has moved since the merge"
    ;;
  refs/heads/develop|"refs/heads/release/$release")
    target="release/$release"
    [[ $develop == "$RELEASE_SHA" ]] || fail "the release must start at the tip of develop"
    ;;
  *) fail "unexpected release ref $GITHUB_REF" ;;
esac

for existing in "$tag" "$release"; do
  if git show-ref --verify --quiet "refs/tags/$existing"; then
    fail "tag $existing already exists"
  fi
done

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git switch --detach "$RELEASE_SHA"
npm version "$release" --no-git-tag-version --ignore-scripts
test_and_pack
git commit -m "Release $release" -- package.json package-lock.json
stable=$(git rev-parse HEAD)
git tag -a "$tag" -m "Release $release"

git switch --detach "$develop"
[[ $(node -p "require('./package.json').version") == "$snapshot" ]] ||
  fail "develop is no longer on $snapshot"
# A squash or rebase can give the merged changes different commit IDs.
# Reconcile those changes before merging the stable version bump.
if ! git merge-base --is-ancestor "$develop" "$RELEASE_SHA"; then
  git merge --no-edit "$RELEASE_SHA"
fi
git merge --no-ff --no-commit "$stable"
npm version "$next" --no-git-tag-version --ignore-scripts
git add package.json package-lock.json
git commit -m "Merge $tag and start $next"

# A concurrent change to either branch or a conflicting tag rejects the entire push.
git push --atomic origin "HEAD:refs/heads/develop" "$stable:refs/heads/$target" "refs/tags/$tag"
printf 'tag=%s\narchive=%s\n' "$tag" "$archive" >> "$GITHUB_OUTPUT"
