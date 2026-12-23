import prettier from 'prettier';
import ts from 'typescript';
import { parseSource, symbolOf } from './extractFunctions';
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
  /** Called when Prettier cannot parse a snippet and the original text is kept. */
  onFormatError?: (error: SyntaxError, index: number) => void;
  /** @deprecated Reserved for compatibility. Has no effect. */
  includeWrapperReturns?: boolean;
}

function usesPrivateName(fn: ts.FunctionExpression, program: ts.Program) {
  function visit(node: ts.Node): boolean | undefined {
    if (
      ts.isIdentifier(node) &&
      node !== fn.name &&
      node.text === fn.name?.text &&
      symbolOf(program.getTypeChecker(), node)?.valueDeclaration === fn
    )
      return true;
    return ts.forEachChild(node, visit);
  }
  return ts.forEachChild(fn, visit);
}

function snippetName(fn: Callable, program: ts.Program): string {
  const expression =
    ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) ? outerExpression(fn) : undefined;
  const parent = (expression ?? fn).parent;
  // An expression can refer to its private name independently of its variable.
  if (
    ts.isVariableDeclaration(parent) &&
    ts.isFunctionExpression(fn) &&
    fn.name &&
    usesPrivateName(fn, program)
  )
    return fn.name.text;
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

function startsWithAnonymousFunction(code: string) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, undefined, code);
  let token = scanner.scan();
  if (token === ts.SyntaxKind.AsyncKeyword) {
    token = scanner.scan();
    if (scanner.hasPrecedingLineBreak()) return false;
  }
  if (token !== ts.SyntaxKind.FunctionKeyword) return false;
  token = scanner.scan();
  if (token === ts.SyntaxKind.AsteriskToken) token = scanner.scan();
  return token === ts.SyntaxKind.OpenParenToken || token === ts.SyntaxKind.LessThanToken;
}

/** Return function snippets in source order. These may still refer to enclosing bindings. */
export function extractFunctionsFromCode(code: string, options: ExtractOptions = {}): string[] {
  const selected = selectFunctions(options);
  // Give a pasted function expression context without enclosing any trailing
  // semicolon or comment in parentheses. The parser never executes this code.
  const prefix = startsWithAnonymousFunction(code) ? 'void ' : '';
  const { source, program } = parseSource(code, options.fileName, { prefix });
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
      const name = snippetName(node, program);
      const print = (block: ts.Block) => {
        const declaration = ts.factory.createFunctionDeclaration(
          ts.getModifiers(node)?.filter((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword),
          node.asteriskToken,
          name,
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
        // A string exposed by the first removal must not become a directive.
        const index = statements.findIndex((stmt, i) => stmt !== body.statements[i]);
        const next = statements[index];
        if (next && ts.isExpressionStatement(next) && ts.isStringLiteral(next.expression)) {
          statements[index] = ts.factory.updateExpressionStatement(
            next,
            ts.factory.createParenthesizedExpression(next.expression),
          );
        }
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
export async function formatFunctions(
  list: string[],
  parser = 'babel-ts',
  onFormatError?: ExtractOptions['onFormatError'],
): Promise<string[]> {
  // Validate a requested parser even when the selection matched no functions.
  if (!list.length) await prettier.format('', { parser });
  return Promise.all(
    list.map(async (fn, index) => {
      try {
        return (await prettier.format(fn, { parser, embeddedLanguageFormatting: 'off' })).trim();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        onFormatError?.(error, index);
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
  return options.format
    ? formatFunctions(list, options.prettierParser, options.onFormatError)
    : list;
}
