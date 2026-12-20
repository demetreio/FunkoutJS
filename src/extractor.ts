import prettier from 'prettier';
import ts from 'typescript';
import { parseSource } from './extractFunctions';

export interface ExtractOptions {
  /** Select the input syntax. Pass a .tsx or .jsx filename for JSX. */
  fileName?: string;
  /** Set to false to also include the original body when nested declarations are removed. */
  dedupe?: boolean;
  /** Format snippets returned by extractAndFormat. */
  format?: boolean;
  prettierParser?: string;
  /** @deprecated Reserved for compatibility. Has no effect. */
  includeWrapperReturns?: boolean;
}

type Callable =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isCallable(node: ts.Node): node is Callable {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function snippetName(fn: Callable): string {
  const parent = fn.parent;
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
  if (ts.isCallExpression(parent) && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
    const callee = parent.expression;
    const base = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)
        ? callee.name.text
        : 'callee';
    const index = parent.arguments.indexOf(fn);
    if (index >= 0) return `${base}_arg${index}`;
  }
  if (ts.isArrowFunction(fn)) return 'anonymousArrow';
  if (ts.isFunctionDeclaration(fn)) return 'anonymousDecl';
  return 'anonymousFunc';
}

/** Return function snippets in source order. These may still refer to enclosing bindings. */
export function extractFunctionsFromCode(code: string, options: ExtractOptions = {}): string[] {
  const { source } = parseSource(code, options.fileName);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const snippets: string[] = [];

  function visit(node: ts.Node) {
    if (isCallable(node) && node.body) {
      const body = ts.isBlock(node.body)
        ? node.body
        : ts.factory.createBlock([ts.factory.createReturnStatement(node.body)], true);

      // Remove only standalone declarations. Removing an inline callback or
      // an initializer would leave a hole in the enclosing expression.
      const statements = body.statements.filter((stmt) => !ts.isFunctionDeclaration(stmt));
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
