# Contributing

## Local development

Use Node.js 24, npm and Git. The release integration test uses Bash, which
comes with Git for Windows. From the project root, run

```sh
npm ci
npm test
node dist/index.js --refactor samples/simple_sample.ts
node dist/index.js samples/sample.tsx --json
```

`npm run funkoutjs -- simple_sample.ts` writes the refactored example to
`generated/simple_sample.ts`.

## Testing

`npm test` builds the CLI and runs the TypeScript suites with Jest and
`ts-jest`. The npm scripts enable Node's VM modules so Prettier can load
its modules inside Jest. Node may print an experimental feature warning.

```sh
npm test -- test/extractFunctions.test.ts
npm test -- -t "cyclic import"
npm run test:watch
```

In watch mode, run `npm run dev` in another terminal to keep the compiled
CLI up to date. The library tests import TypeScript directly from `src/`.

## Before opening a pull request

- Add a Jest regression test in `test/*.test.ts`.
  For refactors, compare behavior before and after the change.
- Run `npm test` and `npm run lint:types`. Run `npm pack --dry-run` to
  inspect the files that users will receive.
- Document user-facing changes in the README and changelog.

Pull requests type-check the source and tests, run Jest and install the
packed archive in an empty project to check the CLI and library entry points.
The consumer also compiles both TypeScript imports with Node and Node16 resolution.
`test/release.test.ts` runs the real release script against a temporary
local Git remote with an offline npm fixture.

## Release process

Keep `develop` at `X.Y.Z-SNAPSHOT` and update the changelog there. To release,
merge a pull request from this repository's `develop` branch into `master`.
Keep `develop` available for the automatic version bump. Closing the PR
without merging, merging another branch or pushing directly to `master`
does not trigger a release.

For example, when `develop` contains `1.0.1-SNAPSHOT`, the
[release workflow](.github/workflows/release.yml) does the following.

1. Checks out the merged commit, sets the manifest and lockfile to `1.0.1`,
   runs the tests and packs the library.
2. Commits `1.0.1` on `master`, tags it `v1.0.1`, then merges that commit
   into `develop` with version `1.0.2-SNAPSHOT`.
3. Pushes both branches and the tag atomically, then attaches
   `funkoutjs-1.0.1.tgz` to a GitHub Release. The npm registry is unchanged.

The workflow needs write access to both branches and tags. Existing tags
with or without the `v` prefix prevent reusing a version.

For a release that leaves `master` unchanged, the existing alternatives are
**Run workflow** on `develop` or creating `release/X.Y.Z` at the tip of
`develop`. Both put the stable commit on `release/X.Y.Z` and advance
`develop`. Use only one trigger per version.

### Recover an interrupted publication

If GitHub has the release tag and the next snapshot but the release or its
archive is missing, choose **Run workflow** on `develop`. Enter the stable
version in `recover_version`, for example `1.0.1` without the `v` prefix.
Leaving it blank starts a new release.

Recovery checks the annotated tag and its version bump in `develop` history,
then rebuilds and tests the tagged commit. It creates a missing release or
uploads a missing archive. A completed release is left alone. Drafts,
prereleases and mismatched assets need manual inspection. Recovery never
pushes branches or tags and never overwrites an asset.
