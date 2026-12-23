# FunkoutJS

Move independent nested functions to file scope in JavaScript, TypeScript, JSX and TSX.
Use the command line to preview a refactor or call the library from your own tools.

## Install

Use Node.js 20 or newer. Install the package archive from a
[GitHub release](https://github.com/demetreio/FunkoutJS/releases) or a local build.
For example, with the 1.0.1 release archive in your project directory, run

```sh
npm install --save-dev ./funkoutjs-1.0.1.tgz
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

For JavaScript refactors, the CLI reads `checkJs` from the closest
`tsconfig.json` or `jsconfig.json`, including inherited settings. Use
`--check-js` if you enable checking elsewhere. This keeps functions that
depend on types inferred at the call site in place.

## Choose which functions to extract

Use `--kinds` to include functions matching **any** listed kind. Use
`--exclude-kinds` to skip matches, even if they were included. Both options
accept comma-separated names and can be repeated. Omitting both considers
all functions. The same filters work for snippets and whole-file refactoring.

```sh
# Move only independent arrows and function expressions, skipping async functions.
npx funkout app.js --refactor --kinds arrow,expression --exclude-kinds async

# Leave short helpers inline.
npx funkout app.ts --refactor --exclude-kinds one-line

# Inspect anonymous functions, including callbacks.
npx funkout app.js --json --kinds anonymous
```

| Kind                         | What it matches                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `declaration`                | Function declarations such as `function add() {}`                                   |
| `expression`                 | Named or anonymous `function` expressions                                           |
| `arrow`                      | Arrow functions with an expression or block body                                    |
| `anonymous`                  | Arrows and functions without an explicit name, including `const f = function () {}` |
| `one-line`                   | A function that starts and ends on the same line in the original source             |
| `async`, `generator`         | Functions with the corresponding modifier                                           |
| `callback`                   | Inline functions passed as arguments to calls or constructors                       |
| `iife`                       | Immediately invoked function expressions, including arrows                          |
| `method`, `getter`, `setter` | Object and class methods or accessors                                               |

Filters preserve the [safety checks](#what-stays-local). For example, a
one-line `const twice = n => n * 2` inside a function can move when called
directly. A one-line `const scale = n => n * factor` capturing a parameter
of its enclosing function stays local. A helper that needs an excluded local
function also stays local.

The `one-line` filter counts lines in each input. A refactor can reformat
an excluded helper across multiple lines, so applying the same filter to
that result can select different functions on a second pass.

## Inspect functions

Without `--refactor`, FunkoutJS lists function snippets in source order. The
list includes declarations, arrows, function expressions, methods, accessors
and callbacks. Use these snippets for analysis. They can still depend on
surrounding variables, and generated names can repeat.
Recursive function expressions keep their internal name when they refer to it.
If Prettier cannot parse a snippet, the CLI keeps it unformatted and writes
a warning to standard error. JSON output stays on standard output.
Snippet mode also accepts a standalone expression such as
`function (x) { return x * 2; }` and gives it a name. Whole-file refactoring
requires valid source code.

```sh
npx funkout names.ts
npx funkout names.ts --json --format -o functions.json
```

| Option                          | Effect                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `--refactor`                    | Return the complete file with eligible helpers moved.                                         |
| `--check-js`                    | Preserve checked JavaScript inference with `--refactor` or `--sample`.                        |
| `--kinds <list>`                | Include functions matching any listed kind.                                                   |
| `--exclude-kinds <list>`        | Skip functions matching any listed kind.                                                      |
| `-o, --output <path>`           | Write either mode's output to a file.                                                         |
| `--json`                        | Return a JSON array of snippet strings.                                                       |
| `--format`                      | Format snippets with Prettier.                                                                |
| `--parser <name>`               | Select a Prettier parser for `--format`. Defaults to `babel-ts`.                              |
| `--no-dedupe`                   | Include the original snippet when removing nested declarations changes its body.              |
| `--sample`                      | Refactor a file in your own `./samples/` into `./generated/`. Examples are in the repository. |
| `-h, --help` or `-v, --version` | Show help or the installed version.                                                           |

## Library

```js
import { readFile } from 'node:fs/promises';
import { extractFunctions, extractFunctionsFromCode } from 'funkoutjs';

const code = await readFile('names.ts', 'utf8');
const refactored = await extractFunctions(code, 'names.ts');
const snippets = extractFunctionsFromCode(code, { fileName: 'names.ts' });

const selected = await extractFunctions(code, {
  fileName: 'names.ts',
  kinds: ['declaration', 'arrow'],
  excludeKinds: ['async'],
});
```

CommonJS callers can use `require('funkoutjs')`. TypeScript declarations are
included. Pass a filename to select the syntax, especially for JSX or TSX.
The default is `input.ts`. The library reads the supplied string and never
executes the input.

- `extractFunctions(code, options?)` returns a promise for the complete file. It also accepts `extractFunctions(code, fileName, options?)`. Pass `checkJs: true` in the `RefactorOptions` for JavaScript projects that enable type checking. The library does not read project configuration.
- `extractFunctionsFromCode(code, options?)` returns a string array. Options include `fileName` and `dedupe` (default `true`).
- `extractFunctionsFromSourceFile(source, options?)` accepts TypeScript and ts-morph source files.
- `extractAndFormat(code, options?)` returns a promise for the snippet list. Set `format: true` to format it and optionally set `prettierParser`.
- `formatFunctions(list, parser?, onFormatError?)` formats an existing snippet list asynchronously. This function and `extractAndFormat` accept an optional `onFormatError(error, index)` callback for unformatted snippets. The index starts at zero.

All extraction APIs accept `kinds` and `excludeKinds` arrays. An empty
`kinds` array selects nothing. TypeScript users can import `FunctionKind`
and `FunctionSelection` for reusable configurations.

## What stays local

The refactor considers named function declarations and single `const` bindings
to arrows or function expressions directly inside function bodies. Helpers
can move together, including mutually recursive functions. Parentheses and
TypeScript assertions around an initializer are supported.

An independent nested anonymous function called immediately can move to a
new file-scope `const` such as `anonymousHelper1`. Its arguments are still
evaluated at the original call site. In TypeScript and `@ts-check` files,
calls that rely on inferred parameter or contextual return types stay local.

- Closures over local state or types, including JSDoc types, stay in place.
  So do conflicting names, functions passed as values and helpers that depend
  on context such as `this`, `arguments` or JSX.
- A helper that reads a file-scope variable with a narrowed type stays local.
  This protects checks such as `if (!value) return` in the enclosing function.
  The check is conservative and can also keep a helper that performs its own guard.
- The refactor checks TypeScript's built-in JavaScript and DOM declarations.
  Helpers named after globals such as `Object` and `open` stay local, including
  in modules. In checked code, unresolved bindings and file-scope values
  typed as `any` can also prevent extraction.
- In scripts, global object properties can conflict with lifted declarations.
  In modules with runtime imports or re-exports, called `const` helpers stay
  local to avoid initialization errors in circular imports.
- Generators and async generators stay local so separate calls to the
  enclosing function keep their own iterator prototypes.
- Inline callbacks, returned function values, methods and accessors are
  available as snippets. The refactor can move eligible helpers inside them
  while preserving the original function objects.
- Files with `with`, direct `eval` references or property accesses such as
  `globalThis.eval` are left alone. Scripts also stay unchanged if they
  reference `Function`, read `.constructor`, pass the global object around
  or use a computed property whose key is unknown. In non-strict scripts,
  reading `.caller` can expose the identity of a helper, so it also prevents lifting.

Files with no eligible helpers are returned unchanged. Changed files are
formatted with Prettier's defaults, with embedded language formatting disabled
to protect tagged template contents.

Analysis covers one file at a time. Review shared globals and run your project's
type checks and tests before replacing source files.

[Contributing](https://github.com/demetreio/FunkoutJS/blob/develop/CONTRIBUTING.md) ·
[Changelog](https://github.com/demetreio/FunkoutJS/blob/develop/CHANGELOG.md) ·
[MIT license](LICENSE)
