import prettier from 'prettier';
import ts from 'typescript';
import { parseSource } from './extractFunctions';
import {
  Callable,
  FunctionOptions,
  isCallable,
  outerExpression,
  selectFunctions,
} from './functionKinds';

export type { FunctionKind, FunctionOptions, FunctionSelection } from './functionKinds';

export interface ExtractOptions extends FunctionOptions {
  /** Set to false to also include the original body when nested declarations are removed. */
  dedupe?: boolean;
  /** Format snippets returned by extractAndFormat. */
  format?: boolean;
  prettierParser?: string;
  /** @deprecated Reserved for compatibility. Has no effect. */
  includeWrapperReturns?: boolean;
}

function snippetName(fn: Callable): string {
  const expression =
    ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) ? outerExpression(fn) : undefined;
  const parent = (expression ?? fn).parent;
  const property = ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent);
  const name = ts.isVariableDeclaration(parent)
    ? parent.name
    : fn.name ?? (property ? parent.name : undefined);
  if (name && ts.isIdentifier(name)) {
    // A method can be called "default" even though a function cannot.
    const keyword = ts.identifierToKeywordKind(name);
    if (
      keyword !== undefined &&
      (keyword <= ts.SyntaxKind.LastFutureReservedWord || keyword === ts.SyntaxKind.AwaitKeyword)
    ) {
      return `_${name.text}`;
    }
    return name.text;
  }
  if (expression && (ts.isCallExpression(parent) || ts.isNewExpression(parent))) {
    const callee = parent.expression;
    const base = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)
        ? callee.name.text
        : 'callee';
    const index = parent.arguments?.indexOf(expression) ?? -1;
    if (index >= 0) return `${base}_arg${index}`;
  }
  if (ts.isArrowFunction(fn)) return 'anonymousArrow';
  if (ts.isFunctionDeclaration(fn)) return 'anonymousDecl';
  return 'anonymousFunc';
}

/** Return function snippets in source order. These may still refer to enclosing bindings. */
export function extractFunctionsFromCode(code: string, options: ExtractOptions = {}): string[] {
  const selected = selectFunctions(options);
  // Give a pasted function expression context without enclosing any trailing
  // semicolon or comment in parentheses. The parser never executes this code.
  const input = /^\s*(?:async[ \t]+)?function\s*\*?\s*[(<]/.test(code) ? `void ${code}` : code;
  const { source } = parseSource(input, options.fileName);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const snippets: string[] = [];

  function visit(node: ts.Node) {
    if (isCallable(node) && node.body && selected(node)) {
      const body = ts.isBlock(node.body)
        ? node.body
        : ts.factory.createBlock([ts.factory.createReturnStatement(node.body)], true);

      // Remove only standalone declarations. Removing an inline callback or
      // an initializer would leave a hole in the enclosing expression.
      const statements = body.statements.filter(
        (stmt) => !ts.isFunctionDeclaration(stmt) || !selected(stmt),
      );
      const print = (block: ts.Block) => {
        const declaration = ts.factory.createFunctionDeclaration(
          ts.getModifiers(node)?.filter((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword),
          node.asteriskToken,
          snippetName(node),
          node.typeParameters,
          node.parameters,
          node.type,
          block,
        );
        snippets.push(printer.printNode(ts.EmitHint.Unspecified, declaration, source).trim());
      };
      if (statements.length === body.statements.length) {
        print(body);
      } else {
        print(ts.factory.updateBlock(body, statements));
        if (options.dedupe === false) print(body);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return snippets;
}

/** Accept both TypeScript and ts-morph source files without requiring a second compiler. */
export function extractFunctionsFromSourceFile(
  root: { getFullText(): string; getFilePath?(): string; fileName?: string },
  options: ExtractOptions = {},
): string[] {
  return extractFunctionsFromCode(root.getFullText(), {
    ...options,
    fileName: options.fileName ?? root.getFilePath?.() ?? root.fileName,
  });
}

/** Format snippets individually, leaving context-dependent syntax intact on parse errors. */
export async function formatFunctions(list: string[], parser = 'babel-ts'): Promise<string[]> {
  return Promise.all(
    list.map(async (fn) => {
      try {
        return (await prettier.format(fn, { parser })).trim();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return fn.trim();
      }
    }),
  );
}

export async function extractAndFormat(
  code: string,
  options: ExtractOptions = {},
): Promise<string[]> {
  const list = extractFunctionsFromCode(code, options);
  return options.format ? formatFunctions(list, options.prettierParser) : list;
}
