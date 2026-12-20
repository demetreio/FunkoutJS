#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { extractFunctionsFromSourceFile, extractFunctionsFromCode, extractAndFormat, ExtractOptions } from './extractor';

export * from './extractor';
export { extractFunctions } from './extractFunctions';

interface CLIArgs extends ExtractOptions {
  inputPath?: string;
  outputPath?: string;
  json?: boolean;
  help?: boolean;
  parser?: string;
  noDedupe?: boolean;
}

function printHelp() {
  console.log(`funkout - Extract nested functions\n\nUsage: funkout [options] <file>\n\nOptions:\n  --format              Format each function with prettier before output\n  --parser <name>       Prettier parser (default: babel-ts)\n  --output <file>       Write output to file (overwrites)\n  --json                Emit JSON array instead of plain text\n  --no-dedupe           Do not deduplicate by start position\n  --version             Show version\n  --help                Show help\n`);
}

function parseArgs(argv: string[]): CLIArgs {
  const args: CLIArgs = { dedupe: true };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    switch (t) {
      case '--help':
      case '-h':
        args.help = true; break;
      case '--format':
        args.format = true; break;
      case '--parser':
        args.prettierParser = argv[++i]; break;
      case '--output':
        args.outputPath = argv[++i]; break;
      case '--json':
        args.json = true; break;
      case '--no-dedupe':
        args.noDedupe = true; args.dedupe = false; break;
      case '--version':
        try { const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')); console.log(pkg.version || ''); process.exit(0);} catch { console.log(''); process.exit(0);} break;
      default:
        if (!t.startsWith('-') && !args.inputPath) args.inputPath = t; else {
          console.error(`Unknown argument: ${t}`);
          process.exit(1);
        }
    }
  }
  return args;
}

async function runCLI() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  if (args.help || !args.inputPath) { printHelp(); process.exit(args.inputPath ? 0 : 1); }

  const fullPath = path.resolve(process.cwd(), args.inputPath!);
  if (!fs.existsSync(fullPath)) {
    console.error(`Input file not found: ${fullPath}`);
    process.exit(1);
  }
  const code = fs.readFileSync(fullPath, 'utf8');
  let list = args.format ? await extractAndFormat(code, { format: true, prettierParser: args.prettierParser, dedupe: args.dedupe }) : extractFunctionsFromCode(code, { dedupe: args.dedupe });

  if (args.json) {
    const json = JSON.stringify(list, null, 2);
    if (args.outputPath) {
      fs.writeFileSync(args.outputPath, json + '\n');
    } else {
      console.log(json);
    }
  } else {
    const joined = list.join('\n\n');
    if (args.outputPath) {
      fs.writeFileSync(args.outputPath, joined + '\n');
    } else {
      console.log(joined);
    }
  }
}

if (require.main === module) {
  runCLI().catch(err => { console.error(err); process.exit(1); });
}
