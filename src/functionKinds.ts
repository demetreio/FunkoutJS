import * as ts from 'typescript';

export const functionKinds = [
  'declaration',
  'expression',
  'arrow',
  'method',
  'getter',
  'setter',
  'anonymous',
  'one-line',
  'async',
  'generator',
  'callback',
  'iife',
] as const;

export type FunctionKind = (typeof functionKinds)[number];

export interface FunctionSelection {
  /** Match any listed kind. Omit to consider every function. */
  kinds?: readonly FunctionKind[];
  /** Skip functions matching any of these kinds, even if included above. */
  excludeKinds?: readonly FunctionKind[];
}

export interface FunctionOptions extends FunctionSelection {
  /** Select the input syntax. Pass a .tsx or .jsx filename for JSX. */
  fileName?: string;
}

export type Callable = Exclude<ts.FunctionLikeDeclaration, ts.ConstructorDeclaration>;

export function isCallable(node: ts.Node): node is Callable {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

export function isWrapper(
  node: ts.Node,
): node is
  | ts.ParenthesizedExpression
  | ts.AssertionExpression
  | ts.SatisfiesExpression
  | ts.NonNullExpression {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

export function outerExpression(node: ts.Expression): ts.Expression {
  while (isWrapper(node.parent) && node.parent.expression === node) node = node.parent;
  return node;
}

function matches(fn: Callable, kind: FunctionKind): boolean {
  switch (kind) {
    case 'declaration':
      return ts.isFunctionDeclaration(fn);
    case 'expression':
      return ts.isFunctionExpression(fn);
    case 'arrow':
      return ts.isArrowFunction(fn);
    case 'method':
      return ts.isMethodDeclaration(fn);
    case 'getter':
      return ts.isGetAccessorDeclaration(fn);
    case 'setter':
      return ts.isSetAccessorDeclaration(fn);
    case 'anonymous':
      return !fn.name;
    case 'one-line': {
      const source = fn.getSourceFile();
      const start = source.getLineAndCharacterOfPosition(fn.getStart(source));
      return start.line === source.getLineAndCharacterOfPosition(fn.end).line;
    }
    case 'async':
      return !!ts.getModifiers(fn)?.some((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword);
    case 'generator':
      return !!fn.asteriskToken;
    case 'callback':
    case 'iife': {
      if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
      const expr = outerExpression(fn);
      const parent = expr.parent;
      if (kind === 'iife') return ts.isCallExpression(parent) && parent.expression === expr;
      return (
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== expr
      );
    }
  }
}

export function validateKinds(kinds: readonly string[]): asserts kinds is readonly FunctionKind[] {
  if (!Array.isArray(kinds)) throw new TypeError('Expected an array of function kinds.');
  for (const kind of kinds) {
    if (!functionKinds.some((known) => known === kind)) {
      throw new Error(`Unknown function kind "${kind}". Choose from ${functionKinds.join(', ')}.`);
    }
  }
}

export function selectFunctions({ kinds, excludeKinds = [] }: FunctionSelection) {
  if (kinds !== undefined) validateKinds(kinds);
  validateKinds(excludeKinds);
  return (fn: Callable) =>
    (kinds === undefined || kinds.some((kind) => matches(fn, kind))) &&
    !excludeKinds.some((kind) => matches(fn, kind));
}
