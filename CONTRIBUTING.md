# Contributing

## Local development

Use Node.js 24 and npm. From the project root, run

```sh
npm ci
npm test
node dist/index.js --refactor samples/simple_sample.ts
node dist/index.js samples/sample.tsx --json
```

`npm run funkoutjs -- simple_sample.ts` writes the refactored example to
`generated/simple_sample.ts`. For watch mode, run `npm run dev` and
`npm run test:watch` in separate terminals.

## Before opening a pull request

- Add a regression test under `test/` with Node's built-in test runner.
  For refactors, compare behavior before and after the change.
- Run `npm test` and `npm run lint:types`. Run `npm pack --dry-run` to
  inspect the files that users will receive.
- Document user-facing changes in the README and changelog.

Pull requests run the tests and install the packed archive in an empty project
to check the CLI and library entry points. They also run `bash test/release.sh`,
which simulates a merge and release against a temporary local Git remote.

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
