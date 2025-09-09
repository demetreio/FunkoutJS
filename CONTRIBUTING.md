# Contributing

Thanks for your interest in contributing! Please follow these guidelines to help keep the project healthy.

## Development Setup
1. Fork and clone
2. `npm install`
3. `npm run build` to compile TypeScript
4. `npm test` to run the Vitest suite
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

## Release Process
1. Update CHANGELOG.md with new version section
2. Bump version in package.json (semver)
3. `npm run build && npm test`
4. `npm publish --access public` (when ready)

## Roadmap Ideas (Issues Welcome)
- JSX attribute callback extraction naming
- Option to suppress wrapper-only functions
- Structured output with positions & original text
- Source maps / mapping data

---
Thanks for contributing!

