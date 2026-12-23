#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { extractFunctions } from './extractFunctions';
import { extractAndFormat } from './extractor';
import { functionKinds, validateKinds, FunctionKind } from './functionKinds';

export * from './extractor';
export type { RefactorOptions } from './extractFunctions';
export { extractFunctions };

const help = `Usage: funkout <file> [options]

List function snippets from JavaScript, TypeScript, JSX or TSX source.

  --refactor            Print the complete file with independent helpers lifted
  --check-js            Preserve checked JavaScript inference during refactoring
  --kinds <list>        Include any of these comma-separated function kinds
  --exclude-kinds <list> Skip these kinds even when included
  -o, --output <file>   Write to a separate file instead of stdout
  --json                Print the snippet list as a JSON array
  --format              Format snippets with Prettier
  --parser <name>       Set the Prettier parser for --format (default: babel-ts)
  --no-dedupe           Also include bodies before nested declarations are removed
  --sample              Refactor a file in your ./samples/ into ./generated/
  -v, --version         Show version
  -h, --help            Show help

Kinds: ${functionKinds.join(', ')}
Example: funkout app.ts --refactor --kinds declaration,arrow -o app.refactored.ts
Refactoring always checks whether a selected helper is safe to move.`;

function projectChecksJs(input: string): boolean {
  if (!/\.(?:[cm]?js|jsx)$/i.test(input)) return false;
  let directory = path.dirname(path.resolve(input));
  while (true) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const file = path.join(directory, name);
      if (!ts.sys.fileExists(file)) continue;
      const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
      if (error) return true; // Keep contextual types when the config is unreadable.
      // Resolve inherited options without enumerating the project's files.
      const { options } = ts.parseJsonConfigFileContent(
        config,
        { ...ts.sys, readDirectory: () => [] },
        directory,
        {},
        file,
      );
      return !!options.checkJs;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function parseKinds(values?: string[]): readonly FunctionKind[] | undefined {
  if (!values) return;
  const kinds = values.flatMap((value) => value.split(',').map((kind) => kind.trim()));
  validateKinds(kinds);
  return kinds;
}

function writeOutput(input: string, output: string, text: string) {
  // Check the destination and its parents before creating any directories.
  const destination = path.resolve(output);
  for (let entry = destination; entry !== path.dirname(entry); entry = path.dirname(entry)) {
    const info = lstatSync(entry, { throwIfNoEntry: false });
    if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1)) {
      throw new Error(`Refusing to write through a link: ${entry}`);
    }
  }
  // An input link can also point back to an ordinary output file.
  const existing = statSync(destination, { bigint: true, throwIfNoEntry: false });
  if (existing) {
    const source = statSync(input, { bigint: true });
    if (source.dev === existing.dev && source.ino === existing.ino) {
      throw new Error('Refusing to overwrite the input: both paths point to the same file.');
    }
  }
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, text);
}

async function runCLI() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      output: { type: 'string', short: 'o' },
      refactor: { type: 'boolean' },
      'check-js': { type: 'boolean' },
      kinds: { type: 'string', multiple: true },
      'exclude-kinds': { type: 'string', multiple: true },
      sample: { type: 'boolean' },
      format: { type: 'boolean' },
      parser: { type: 'string' },
      json: { type: 'boolean' },
      'no-dedupe': { type: 'boolean' },
    },
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log(require('../package.json').version);
  if (positionals.length !== 1) throw new Error(help);

  const [file] = positionals;
  const refactor = values.refactor || values.sample;
  if (refactor && (values.json || values.format || values.parser || values['no-dedupe'])) {
    throw new Error('Snippet options cannot be combined with whole-file refactoring.');
  }
  if (values.parser && !values.format) throw new Error('--parser requires --format.');
  if (values['check-js'] && !refactor)
    throw new Error('--check-js requires --refactor or --sample.');
  if (values.sample) {
    if (values.output) throw new Error('--sample already writes to generated/.');
    if (path.parse(file).root || file.split(/[\\/]/).includes('..')) {
      throw new Error("Use a relative path inside samples/ without '..'.");
    }
  }
  const selection = {
    kinds: parseKinds(values.kinds),
    excludeKinds: parseKinds(values['exclude-kinds']),
  };
  const input = values.sample ? path.join('samples', file) : file;
  const output = values.sample ? path.join('generated', file) : values.output;
  const code = readFileSync(input, 'utf8');
  let result: string;
  if (refactor) {
    result = await extractFunctions(code, input, {
      ...selection,
      checkJs: values['check-js'] || projectChecksJs(input),
    });
  } else {
    const list = await extractAndFormat(code, {
      ...selection,
      fileName: input,
      format: values.format,
      prettierParser: values.parser,
      onFormatError(error, index) {
        console.warn(`Kept snippet ${index + 1} unformatted. ${error.message.split('\n')[0]}`);
      },
      dedupe: !values['no-dedupe'],
    });
    result = (values.json ? JSON.stringify(list, null, 2) : list.join('\n\n')) + '\n';
  }
  if (output) writeOutput(input, output, result);
  else process.stdout.write(result);
}

if (require.main === module) {
  runCLI().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
