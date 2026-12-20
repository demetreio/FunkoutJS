# FunkoutJS

Move independent nested functions to file scope in JavaScript, TypeScript, JSX and TSX.
Use the command line to preview a refactor or call the library from your own tools.

## Install

Use Node.js 20 or newer. Install the package archive from a
[GitHub release](https://github.com/demetreio/FunkoutJS/releases) or a local build.
For example, with the development archive in your project directory, run

```sh
npm install --save-dev ./funkoutjs-1.0.0-SNAPSHOT.tgz
npx funkout --help
```

Replace the filename with the archive you downloaded. To build an archive from
a checkout, run `npm ci` and `npm pack` in the repository. You can also install
the current development branch directly if you have Git access.

```sh
npm install --save-dev git+https://github.com/demetreio/FunkoutJS.git#develop
```

## Refactor a file

Save this example as `names.ts`.

```ts
export function initials(first: string, last: string) {
  function initial(name: string) {
    return name.trim().slice(0, 1).toUpperCase();
  }

  return initial(first) + initial(last);
}
```

Preview the new file, then write it to a separate path.

```sh
npx funkout names.ts --refactor
npx funkout names.ts --refactor -o names.refactored.ts
```

The exported function keeps its signature. The helper moves to file scope and
stays private to the module.

```ts
export function initials(first: string, last: string) {
  return initial(first) + initial(last);
}

function initial(name: string) {
  return name.trim().slice(0, 1).toUpperCase();
}
```

The CLI prints to standard output by default. `-o` creates missing directories
and replaces an existing output file. It refuses to overwrite the input or
write through linked paths. Relative imports keep their original paths, so
write beside the input if you plan to run the result.

## Inspect functions

Without `--refactor`, FunkoutJS lists function snippets in source order. The
list includes declarations, arrows, function expressions, methods, accessors
and callbacks. Use these snippets for analysis. They can still depend on
surrounding variables, and generated names can repeat.

```sh
npx funkout names.ts
npx funkout names.ts --json --format -o functions.json
```

| Option                          | Effect                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `--refactor`                    | Return the complete file with eligible helpers moved.                            |
| `-o, --output <path>`           | Write either mode's output to a file.                                            |
| `--json`                        | Return a JSON array of snippet strings.                                          |
| `--format`                      | Format snippets with Prettier.                                                   |
| `--parser <name>`               | Select a Prettier parser for `--format`. Defaults to `babel-ts`.                 |
| `--no-dedupe`                   | Include the original snippet when removing nested declarations changes its body. |
| `--sample`                      | Refactor a relative path under `samples/` into `generated/`.                     |
| `-h, --help` or `-v, --version` | Show help or the installed version.                                              |

## Library

```js
import { readFile } from 'node:fs/promises';
import { extractFunctions, extractFunctionsFromCode } from 'funkoutjs';

const code = await readFile('names.ts', 'utf8');
const refactored = await extractFunctions(code, 'names.ts');
const snippets = extractFunctionsFromCode(code, { fileName: 'names.ts' });
```

CommonJS callers can use `require('funkoutjs')`. TypeScript declarations are
included. Pass a filename to select the syntax, especially for JSX or TSX.
The default is `input.ts`. The library reads the supplied string and never
executes the input.

- `extractFunctions(code, fileName?)` returns a promise for the complete file.
- `extractFunctionsFromCode(code, options?)` returns a string array. Options include `fileName` and `dedupe` (default `true`).
- `extractFunctionsFromSourceFile(source, options?)` accepts TypeScript and ts-morph source files.
- `extractAndFormat(code, options?)` returns a promise for the snippet list. Set `format: true` to format it and optionally set `prettierParser`.
- `formatFunctions(list, parser?)` formats an existing snippet list asynchronously.

## What stays local

The refactor considers named function declarations and single `const` bindings
to arrows or function expressions directly inside function bodies. Helpers
can move together, including mutually recursive functions.

- Closures over local state or types, including JSDoc types, stay in place.
  So do conflicting names, functions passed as values and helpers that depend
  on context such as `this`, `arguments` or JSX.
- A helper that reads a file-scope variable with a narrowed type stays local.
  This protects checks such as `if (!value) return` in the enclosing function.
  The check is conservative and can also keep a helper that performs its own guard.
- In scripts, global object properties can conflict with lifted declarations.
  In modules with runtime imports or re-exports, called `const` helpers stay
  local to avoid initialization errors in circular imports.
- Generators and async generators stay local so separate calls to the
  enclosing function keep their own iterator prototypes.
- Files with `with`, direct `eval` references or property accesses such as
  `globalThis.eval` are left alone. Scripts also stay unchanged if they
  reference `Function`, pass the global object around or access it through
  an unknown key. In non-strict scripts, reading `.caller` can expose the
  identity of a helper, so it also prevents lifting.

Files with no eligible helpers are returned unchanged. Changed files are
formatted with Prettier.

Analysis covers one file at a time. Review shared globals and run your project's
type checks and tests before replacing source files.

[Contributing](https://github.com/demetreio/FunkoutJS/blob/develop/CONTRIBUTING.md) ·
[Changelog](https://github.com/demetreio/FunkoutJS/blob/develop/CHANGELOG.md) ·
[MIT license](LICENSE)
