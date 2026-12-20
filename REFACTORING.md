# FunkoutJS

FunkoutJS moves independent nested helpers to the top level of the same JavaScript
or TypeScript file. It keeps existing calls and exports in place.

## Try it

From the project directory, run the following commands with Node.js and npm.

```sh
npm ci
npm test
npm run funkoutjs -- simple_sample.ts
```

Compare [the example](samples/simple_sample.ts) with `generated/simple_sample.ts`.
The generated file has seven top-level functions. Running either version prints
`func2` through `func7` in order.

Place your own file under `samples/` and pass its relative path. For example,
`npm run funkoutjs -- components/Counter.tsx` writes
`generated/components/Counter.tsx`. The CLI creates missing output directories
and replaces an existing output on success. Use `.js`, `.jsx`, `.ts`, `.tsx`,
`.cjs`, `.mjs`, `.cts` or `.mts`.

The Babel demo, `npm run babelfunkout`, parses the transformed example with Babel
and prints it. Add `-- --debug` to inspect the traversal.

## What moves

Given this input,

```ts
export function total(price: number, quantity: number) {
  function round(value: number) {
    return Math.round(value * 100) / 100;
  }
  return round(price * quantity);
}
```

FunkoutJS produces the following file.

```ts
export function total(price: number, quantity: number) {
  return round(price * quantity);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}
```

The extractor looks for named function declarations and single `const` bindings
to arrows or function expressions directly inside function bodies. Helpers can
call one another, including recursively. Passing dependencies as parameters,
as in `round` above, makes helpers easier to extract and test.

The analysis is conservative. Helpers that capture an outer local or type
(including JSDoc types), conflict with another name, escape as callbacks, or
depend on context such as `this`, `arguments` or JSX stay in place. A file with
`eval` or `with` is left alone. Files with no eligible helpers are returned
unchanged. Changed files are formatted with Prettier.

In scripts, accesses such as `globalThis.round` can conflict with a top-level
function declaration. An unknown global property key keeps function declarations
local. In modules with runtime imports or re-exports, called `const` helpers
stay local because a circular import could invoke their caller before the
module initializes.

Analysis covers one file. Check for shared globals in scripts and run your
project's type checks and tests before using the output. Relative imports
keep their original paths. Extracted helpers remain private to the module
unless you explicitly export them.

## Use from code

Run `npm run build` first when working from a checkout. The package exports an
async function. The optional filename selects the syntax and defaults to `input.ts`.

```js
const { extractFunctions } = require("funkoutjs");

const source =
  "function f(x) { function double(n) { return n * 2; } return double(x); }";
extractFunctions(source, "example.js").then(console.log);
```
