import { readFileSync } from "node:fs";
import path from "node:path";
import * as parser from "@babel/parser";
import traverse, { NodePath } from "@babel/traverse";
import { FunctionDeclaration } from "@babel/types";
import generate from "@babel/generator";
import { extractFunctions } from "../extractFunctions";

async function main() {
  const debug = process.argv.includes("--debug");
  const sampleTestCode = readFileSync(
    path.resolve(__dirname, "../../samples/simple_sample.ts"),
    "utf8",
  );
  const ast = parser.parse(await extractFunctions(sampleTestCode), {
    sourceType: "module",
    plugins: ["typescript"],
  });

  // This demo has no closures. Verify the result with a second parser.
  traverse(ast, {
    enter(path: NodePath) {
      if (debug) console.error(path);
    },
    FunctionDeclaration(path: NodePath<FunctionDeclaration>) {
      if (debug) console.error("Found function:", path.node.id?.name);
      if (!path.parentPath.isProgram()) {
        throw new Error(`Still nested: ${path.node.id?.name}`);
      }
    },
  });
  console.log(generate(ast).code);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
