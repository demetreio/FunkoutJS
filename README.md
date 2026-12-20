# funkoutjs

Extract ("funk out") every nested function-like construct from JavaScript / TypeScript source and flatten them into standalone function declarations. Supports:

- Named function declarations
- Arrow functions (block & concise bodies)
- Function expressions
- Methods (class & object literal), getters & setters
- Class property arrow/function initializers
- IIFEs (callee + returned inline functions)
- Returned arrow/functions inside other functions
- Callback / argument inline functions (e.g. map( v => ... ))

Built on top of [ts-morph] for precise AST navigation. Ships both a library API and a CLI.

To keep the complete file and lift only independent helpers, use
[`extractFunctions` or the refactoring CLI](REFACTORING.md). The snippet
extraction API below is intended for code analysis.

## Install

```bash
npm install funkoutjs --save-dev
# or
pnpm add -D funkoutjs
# or
yarn add -D funkoutjs
```

## CLI Usage

```bash
npx funkout path/to/file.ts
```

Options:
```
--format              Format each function with prettier before output
--parser <name>       Prettier parser (default: babel-ts)
--output <file>       Write output to a file (overwrites)
--json                Emit JSON array instead of plain text
--no-dedupe           Do not deduplicate by start position
--version             Show version
--help                Show help
```

Examples:
```bash
# Print all flattened functions
npx funkout src/someFile.ts

# Pretty-print each function
npx funkout src/someFile.ts --format

# Emit JSON array to file
npx funkout src/someFile.ts --json --output extracted.json

# Keep duplicates (for analysis / debugging)
npx funkout src/someFile.ts --no-dedupe
```

## Library API

```ts
import { extractFunctionsFromCode, extractAndFormat } from 'funkoutjs';

const code = `function outer(){ function inner(){ console.log('hi'); } inner(); }`;

// Raw extraction
const list = extractFunctionsFromCode(code); // string[]

// Extract + Prettier format
const formatted = await extractAndFormat(code, { format: true, prettierParser: 'babel-ts' });
```

### `extractFunctionsFromCode(code: string, options?: ExtractOptions): string[]`
Returns an array of standalone `function ...` code strings.

### `extractAndFormat(code: string, options?: ExtractOptions & { format: true }): Promise<string[]>`
Same as above but formats each function string via Prettier.

### Options (`ExtractOptions`)
| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `dedupe` | boolean | `true` | Deduplicate by start position in source file. |
| `format` | boolean | `false` | (Only in `extractAndFormat`) Format each function. |
| `prettierParser` | string | `babel-ts` | Parser passed to Prettier. |
| `includeWrapperReturns` | boolean | *reserved* | Future: exclude trivial wrappers returning a single function. |

## Output Characteristics
- Every function-like is normalized to a `function name(...) { ... }` form.
- Arrow concise bodies are wrapped with `return`.
- Anonymous arrows/expressions are given contextual synthetic names (e.g. `map_arg0`).
- Async / generator markers are preserved (e.g. `async function`, `function *name`).

## Limitations / Roadmap
- JSX attribute arrow/functions not yet explicitly named differently from generic args.
- Potential duplicate synthetic names when same pattern repeats (currently deduped by position). A future option will append a stable suffix.
- Wrapper-return suppression flag (`includeWrapperReturns`) planned.
- Source maps to original spans could be exposed in a structured mode.

## Contributing
1. Fork & clone
2. `npm install`
3. `npm run build` / `npm test`
4. Create a feature branch
5. Submit PR with concise description & before/after examples

Coding guidelines:
- Keep extraction pure & deterministic.
- Avoid regex-based structural edits; rely on AST positions.
- Add at least one Vitest covering new constructs.

## Changelog
See [CHANGELOG.md](./CHANGELOG.md)

## License
[MIT](./LICENSE)

---
Made with curiosity. PRs welcome.

[ts-morph]: https://github.com/dsherret/ts-morph
