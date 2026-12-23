# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

- Fixed lost captures in destructuring defaults, collisions with standard globals and changes to tagged template contents.
- Preserved TypeScript narrowing for standard-library and unresolved values. JavaScript refactoring now observes project `checkJs` settings in the CLI and supports `--check-js` and the library's `checkJs` option.
- Preserved recursive function expression names and directive behavior in snippets. Improved anonymous snippet diagnostics and warnings when formatting fails.
- Rejected duplicate block-scoped declarations and invalid strict directives before writing refactored output.
- Restored TypeScript resolution of `funkoutjs/extractor` for projects using legacy Node module resolution.
- Added manual recovery for interrupted GitHub releases through the `recover_version` workflow input on `develop`.
- Fixed parsing of anonymous function snippets with a semicolon followed by a comment.
- Skip duplicate publication when a merge into `master` exactly matches an existing release tag in its history.

## [1.0.1] - 2026-12-20

- Migrated the library, CLI and release tests to TypeScript and Jest. Type checks now include the tests.
- Added `--kinds` and `--exclude-kinds` to the CLI and matching library options for filtering snippets and whole-file refactors.
- Added support for standalone anonymous snippets, wrapped function initializers and independent nested anonymous calls. One-line functions can be selected separately.
- Preserved resource lifetimes, escaped directives and dynamic access through constructors and computed caller keys.
- Fixed the release workflow so merging a pull request from `develop` into `master` publishes a stable archive and advances `develop` to the next patch snapshot.

## [1.0.0] - 2026-12-20

- Added whole-file refactoring through `funkout --refactor` and `extractFunctions`.
- Added checks for closures, name collisions, circular imports, type dependencies and linked output paths.
- Preserved iterator prototype identity for generators and skipped refactoring when indirect `eval` could observe lifted bindings.
- Prevented non-strict `.caller` access from exposing shared helpers and the `Function` constructor from seeing new script globals.
- Kept helpers local when lifting could lose TypeScript narrowing of a file-scope variable.
- Fixed JSX, accessors and nested declarations in snippet output. `--no-dedupe` now adds the original body only when the flattened body differs.
- Consolidated the CLIs, parser, test runner and documentation. Removed the Babel demo and redundant examples.
- Requires Node.js 20 or newer.

## [0.1.0] - 2025-09-10

### Added

- Initial public release with CLI + library API.
- Extraction of function declarations, arrows, expressions, methods, accessors, class property initializers, IIFEs, returned inline functions, callback arguments.
- Dedupe logic (by start position) with `--no-dedupe` flag.
- Prettier formatting option via `--format` / `prettierParser`.
- Vitest test suite and basic examples.
- Documentation, MIT License, CI workflow scaffold.

### Notes

- Wrapper-return suppression option reserved for future (`includeWrapperReturns`).
