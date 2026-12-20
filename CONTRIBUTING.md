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
to check the CLI and library entry points.

## Release process

Keep `develop` at `X.Y.Z-SNAPSHOT`. Update the changelog on `develop`, then
create a release branch from its current tip when you are ready to publish.
For example, to release `1.0.0-SNAPSHOT` as `1.0.0`, run

```sh
git fetch origin
git push origin refs/remotes/origin/develop:refs/heads/release/1.0.0
```

The [release workflow](.github/workflows/release.yml) checks the branch name
and starting commit, removes `-SNAPSHOT` from the npm manifest and lockfile,
runs the tests, and packs the library. It tags the stable commit
`v1.0.0`, leaves `release/1.0.0` at that commit, and merges `1.0.1-SNAPSHOT`
back into `develop`. These Git updates are pushed atomically. The workflow
then attaches the package archive to a GitHub Release. It leaves `master`
and the npm registry unchanged.

The workflow needs permission to push the branches and tag. Once the workflow
is present on the default branch, selecting **Run workflow** on **develop**
also starts a release. Use only one trigger per version.
