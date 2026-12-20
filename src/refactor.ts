import {
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { extractFunctions } from "./extractFunctions";

async function main() {
  const [fileName, ...extra] = process.argv.slice(2);
  if (!fileName || extra.length) {
    throw new Error("Usage: npm run funkoutjs -- <file in samples/>");
  }
  if (path.parse(fileName).root || fileName.split(/[\\/]/).includes("..")) {
    throw new Error("Use a relative path inside samples/ without '..'.");
  }
  const input = path.join("samples", fileName);
  const output = path.join("generated", fileName);
  const code = readFileSync(input, "utf8");
  const result = await extractFunctions(code, fileName);

  // A linked output (or directory) could redirect the write back into samples.
  for (let entry = output; entry !== "."; entry = path.dirname(entry)) {
    const info = lstatSync(entry, { throwIfNoEntry: false });
    if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1)) {
      throw new Error(`Refusing to write through a link: ${entry}`);
    }
  }
  // The link can also be on the input side, including a parent directory.
  const destination = statSync(output, { bigint: true, throwIfNoEntry: false });
  if (destination) {
    const source = statSync(input, { bigint: true });
    if (source.dev === destination.dev && source.ino === destination.ino) {
      throw new Error(
        "Refusing to overwrite the input: both paths point to the same file.",
      );
    }
  }
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, result);
  console.log(`Wrote ${output}`);
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
