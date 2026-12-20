# Contributing

Thanks for your interest in contributing! Please follow these guidelines to help keep the project healthy.

## Development Setup
1. Fork and clone
2. Use Node.js 24 and run `npm ci`
3. `npm run build` to compile TypeScript
4. `npm test` to run the Node.js and Vitest suites
5. Use `npm run dev` for watch mode while iterating

## Pull Requests
- Keep PRs focused and small when possible
- Provide before/after examples for extraction logic changes
- Add or update at least one test covering new behavior
- Update README / CHANGELOG if user‑facing functionality changes

## Code Style
- Prettier enforces formatting (`npm run format`)
- Prefer explicit naming for helper functions
- Avoid duplicated traversal; keep extraction deterministic

## Tests
Add cases to `tests/` using Vitest. Cover:
- New node kinds (e.g., JSX callbacks when added)
- Edge cases (empty bodies, concise arrows, async/generator)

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
runs both test suites, and packs the library. It tags the stable commit
`v1.0.0`, leaves `release/1.0.0` at that commit, and merges `1.0.1-SNAPSHOT`
back into `develop`. These Git updates are pushed atomically. The workflow
then attaches the package archive to a GitHub Release. It leaves `master`
and the npm registry unchanged.

The workflow needs permission to push the branches and tag. Once the workflow
is present on the default branch, selecting **Run workflow** on **develop**
also starts a release. Use only one trigger per version.

## Roadmap Ideas (Issues Welcome)
- JSX attribute callback extraction naming
- Option to suppress wrapper-only functions
- Structured output with positions & original text
- Source maps / mapping data

---
Thanks for contributing!

