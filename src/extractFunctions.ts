import path from 'node:path';
import ts from 'typescript';
import prettier from 'prettier';

type Helper = ts.FunctionDeclaration | ts.VariableStatement;

function isDirective(
  statement: ts.Statement,
): statement is ts.ExpressionStatement & { expression: ts.StringLiteral } {
  return ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
}

function hasUseStrict(block: ts.SourceFile | ts.Block): boolean {
  for (const statement of block.statements) {
    if (!isDirective(statement)) break;
    if (statement.expression.text === 'use strict') return true;
  }
  return false;
}

// Only lift declarations directly in a function body. A block declaration can
// have conditional initialization or different bindings in sloppy scripts.
function helperName(node: Helper): ts.Identifier | undefined {
  if (!ts.isBlock(node.parent) || !ts.isFunctionLike(node.parent.parent)) return;
  // Removing a declaration must not turn a later string into a directive.
  const statements = node.parent.statements;
  const next = statements[statements.indexOf(node) + 1];
  if (next && isDirective(next)) return;
  // Even a direct generator call exposes the function's prototype through
  // its iterator. Keep that prototype local to each enclosing invocation.
  if (ts.isFunctionDeclaration(node))
    return node.body && !node.asteriskToken ? node.name : undefined;
  const { flags, declarations } = node.declarationList;
  if (!(flags & ts.NodeFlags.Const) || declarations.length !== 1) return;
  const { name, initializer } = declarations[0];
  if (
    ts.isIdentifier(name) &&
    initializer &&
    (ts.isArrowFunction(initializer) ||
      (ts.isFunctionExpression(initializer) && !initializer.asteriskToken))
  ) {
    return name;
  }
}

// In obj.key and { key: value }, key is not a lexical reference.
function isPropertyName(id: ts.Identifier) {
  const { parent } = id;
  return (
    ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
      parent.name === id) ||
    (ts.isBindingElement(parent) && parent.propertyName === id) ||
    (ts.isQualifiedName(parent) && parent.right === id)
  );
}

function symbolOf(checker: ts.TypeChecker, id: ts.Identifier) {
  // In { value }, the property symbol is distinct from the captured variable.
  return ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
}

function isDirectCall(id: ts.Identifier) {
  return ts.isCallExpression(id.parent) && id.parent.expression === id;
}

function isNarrowed(checker: ts.TypeChecker, ref: ts.Symbol, id: ts.Identifier) {
  if (!(ref.flags & ts.SymbolFlags.Variable)) return false;
  const declared = checker.getTypeOfSymbolAtLocation(ref, id.getSourceFile());
  if (ts.isShorthandPropertyAssignment(id.parent)) {
    // The property has a separate symbol. Its inferred type can also widen
    // a literal (e.g. 42 to number) without any enclosing guard.
    const used = checker.getTypeAtLocation(id);
    return used !== declared && used !== checker.getBaseTypeOfLiteralType(declared);
  }
  // Assignable union members can still expose different properties.
  return checker.getTypeOfSymbolAtLocation(ref, id) !== declared;
}

function importsAtRuntime(statement: ts.Statement): boolean {
  if (ts.isImportDeclaration(statement)) return !statement.importClause?.isTypeOnly;
  if (ts.isImportEqualsDeclaration(statement)) return !statement.isTypeOnly;
  return ts.isExportDeclaration(statement) && !!statement.moduleSpecifier && !statement.isTypeOnly;
}

const globalObjects = new Set(['globalThis', 'window', 'self', 'global']);

function accessedProperty(node: ts.Node): string | undefined {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
    const key = node.propertyName ?? node.name;
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
  }
  if (!ts.isExpression(node)) return;
  const access = node.parent;
  if (ts.isPropertyAccessExpression(access) && access.expression === node) {
    return access.name.text;
  }
  if (
    ts.isElementAccessExpression(access) &&
    access.expression === node &&
    ts.isStringLiteralLike(access.argumentExpression)
  ) {
    return access.argumentExpression.text;
  }
}

// These bindings may already exist in a script or the CommonJS wrapper.
const reserved = new Set([
  'undefined',
  'NaN',
  'Infinity',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
]);

function canMove(
  node: Helper,
  name: ts.Identifier,
  symbol: ts.Symbol,
  uses: ts.Identifier[],
  checker: ts.TypeChecker,
): boolean {
  // Don't merge overloads, shadow another name, or share a function object
  // across invocations if it escapes, is reassigned, or has properties.
  if (symbol.declarations?.length !== 1 || reserved.has(name.text)) return false;
  return uses.every((id) => {
    if (id === name) return true;
    if (symbolOf(checker, id) !== symbol || !isDirectCall(id)) return false;

    // A const must still be initialized before every call. Calls from another
    // function could run earlier, even if they appear later in the source.
    return (
      ts.isFunctionDeclaration(node) ||
      (id.pos >= node.end && ts.findAncestor(id, ts.isFunctionLike) === node.parent.parent)
    );
  });
}

// Return the other declarations that would have to move with this helper.
// An implicit dependency on the current context disqualifies it altogether.
function dependenciesOf(node: Helper, checker: ts.TypeChecker): Set<ts.Symbol> | undefined {
  const required = new Set<ts.Symbol>();
  const source = node.getSourceFile();

  function needsContext(child: ts.Node): boolean {
    // JSX can implicitly use an enclosing JSX factory, e.g. React.createElement.
    if (
      ts.isJsxOpeningLikeElement(child) ||
      ts.isJsxOpeningFragment(child) ||
      child.kind === ts.SyntaxKind.ThisKeyword ||
      ts.isThisTypeNode(child) ||
      child.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isPrivateIdentifier(child) ||
      ts.isMetaProperty(child)
    )
      return true;

    if (ts.isIdentifier(child) && !isPropertyName(child)) {
      if (child.text === 'arguments') return true;
      const ref = symbolOf(checker, child);
      // A named function expression has a second, private self-binding.
      if (
        ref?.valueDeclaration &&
        ts.isFunctionExpression(ref.valueDeclaration) &&
        ref.valueDeclaration.name !== child &&
        !isDirectCall(child)
      )
        return true;
      if (ref?.declarations?.some((d) => d.pos < node.pos || d.end > node.end)) {
        if (checker.resolveName(child.text, source, ref.flags, false) !== ref) {
          required.add(ref);
        } else if (isNarrowed(checker, ref, child)) {
          // A guard in the enclosing function may be lost at file scope.
          return true;
        }
      }
    }
    // forEachChild skips JSDoc. Only visit comments owned by this node,
    // since the compiler also returns inherited tags for parameters.
    if (source.flags & ts.NodeFlags.JavaScriptFile) {
      for (const doc of ts.getJSDocCommentsAndTags(child)) {
        if (doc.parent === child && needsContext(doc)) return true;
      }
    }
    return ts.forEachChild(child, needsContext) ?? false;
  }
  return needsContext(node) ? undefined : required;
}

function findHelpers(source: ts.SourceFile, checker: ts.TypeChecker): Helper[] {
  const names = new Map<string, ts.Identifier[]>();
  const candidates = new Map<Helper, ts.Identifier>();
  const isModule = ts.isExternalModule(source);
  const strict = isModule || hasUseStrict(source);
  const canHaveImportCycle = source.statements.some(importsAtRuntime);
  const globalProperties = new Set<string>();
  let dynamicScope = false;

  function canReadBindings(name: string | undefined) {
    return name === 'eval' || (!isModule && name === 'Function');
  }

  function collect(node: ts.Node) {
    // Check properties even when saved for later. In sloppy code a callee
    // can also reveal a directly called helper's identity through .caller.
    const key = accessedProperty(node);
    if (ts.isWithStatement(node) || canReadBindings(key) || (!strict && key === 'caller'))
      dynamicScope = true;
    const isName = ts.isIdentifier(node) && !isPropertyName(node);
    if (isName) {
      if (canReadBindings(node.text)) dynamicScope = true;
      if (!names.has(node.text)) names.set(node.text, []);
      names.get(node.text)!.push(node);
    }
    // In a script a top-level function is also a global object property.
    // Unknown keys and escaped globals may also give access to eval,
    // which can see lexical const bindings. Ignore locally shadowed globals.
    if (
      !isModule &&
      (node.kind === ts.SyntaxKind.ThisKeyword ||
        (isName &&
          globalObjects.has(node.text) &&
          !checker.resolveName(node.text, node, ts.SymbolFlags.Value, true)))
    ) {
      if (key === undefined || globalObjects.has(key)) dynamicScope = true;
      else globalProperties.add(key);
    }
    if (ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) {
      const name = helperName(node);
      if (
        name &&
        !ts.findAncestor(
          node.parent,
          (parent) =>
            ts.isModuleDeclaration(parent) ||
            (!strict && (ts.isClassLike(parent) || (ts.isBlock(parent) && hasUseStrict(parent)))),
        )
      ) {
        candidates.set(node, name);
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(source);
  if (dynamicScope) return [];

  const movable = new Map<ts.Symbol, { helper: Helper; required: Set<ts.Symbol> }>();
  for (const [node, name] of candidates) {
    if (ts.isFunctionDeclaration(node) && globalProperties.has(name.text)) continue;
    const uses = names.get(name.text)!;
    // A circular import can call an exported function before any module
    // initializer runs. Only an unreferenced const is safe in that case.
    if (canHaveImportCycle && ts.isVariableStatement(node) && uses.length > 1) continue;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || !canMove(node, name, symbol, uses, checker)) continue;
    const required = dependenciesOf(node, checker);
    if (required) movable.set(symbol, { helper: node, required });
  }

  // Siblings (including mutually recursive functions) can move together.
  // If one needs local state, every helper depending on it must stay too.
  let changed;
  do {
    changed = false;
    for (const [symbol, { required }] of movable) {
      for (const ref of required) {
        if (!movable.has(ref)) {
          movable.delete(symbol);
          changed = true;
          break;
        }
      }
    }
  } while (changed);
  return Array.from(movable.values(), ({ helper }) => helper);
}

function endWithComments(text: string, end: number) {
  const trailing = ts.getTrailingCommentRanges(text, end);
  return trailing ? trailing[trailing.length - 1].end : end;
}

function lift(source: ts.SourceFile, ordered: Helper[]): string {
  const { text } = source;
  const moved = new Map<Helper, string>();
  let index = 0;

  // The preorder walk puts children immediately after their parent. Cut by
  // source position so identical strings, comments and JSX text are untouched.
  function cut(start: number, end: number): string {
    let result = '';
    while (index < ordered.length && ordered[index].end <= end) {
      const helper = ordered[index++];
      const first = ts.isBlock(helper.parent) && helper.parent.statements[0] === helper;
      const from = first
        ? helper.pos
        : ts.getLeadingCommentRanges(text, helper.pos)?.[0].pos ?? helper.getStart(source);
      const to = endWithComments(text, helper.end);
      // Separate expressions that might otherwise join across the removed node.
      result += text.slice(start, from) + ';';
      const terminator = ts.isVariableStatement(helper) && text[helper.end - 1] !== ';' ? ';' : '';
      moved.set(helper, cut(from, helper.end) + terminator + text.slice(helper.end, to));
      start = to;
    }
    return result + text.slice(start, end);
  }

  // Constants must initialize before top-level calls, after any directives.
  let prefix = ts.getShebang(text)?.length ?? 0;
  for (const comment of ts.getLeadingCommentRanges(text, 0) ?? []) {
    if (
      /^\/\/\/|@ts-(?:no)?check|@jsx|@license|@preserve/.test(text.slice(comment.pos, comment.end))
    ) {
      prefix = comment.end;
    }
  }
  for (const statement of source.statements) {
    if (!isDirective(statement) && !ts.isImportDeclaration(statement)) break;
    prefix = endWithComments(text, statement.end);
  }
  const body = cut(prefix, text.length);
  return [
    text.slice(0, prefix),
    ...ordered.filter(ts.isVariableStatement).map((node) => moved.get(node)),
    body,
    ...ordered.filter(ts.isFunctionDeclaration).map((node) => moved.get(node)),
  ].join('\n\n');
}

/** @internal Shared in-memory parser for the snippet and full-file APIs. */
export function parseSource(code: string, fileName = 'input.ts') {
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(fileName)) {
    throw new Error('Expected a JavaScript or TypeScript source file.');
  }
  const source = ts.createSourceFile(path.basename(fileName), code, ts.ScriptTarget.Latest, true);
  const options: ts.CompilerOptions = {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
    noResolve: true,
    strictNullChecks: true,
    types: [],
  };
  const program = ts.createProgram([source.fileName], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
    fileExists: (name) => name === source.fileName,
    readFile: (name) => (name === source.fileName ? code : undefined),
  });
  const [error] = program.getSyntacticDiagnostics(source);
  if (error) {
    const { line, character } = source.getLineAndCharacterOfPosition(error.start ?? 0);
    throw new SyntaxError(
      `${fileName}:${line + 1}:${character + 1} ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`,
    );
  }

  return { source, program };
}

/** Lift independent helpers in a complete file. The filename selects JS, TS, JSX or TSX syntax. */
export async function extractFunctions(code: string, fileName = 'input.ts'): Promise<string> {
  const { source, program } = parseSource(code, fileName);
  const helpers = findHelpers(source, program.getTypeChecker());
  if (!helpers.length) return code;
  return prettier.format(lift(source, helpers), { filepath: fileName });
}
