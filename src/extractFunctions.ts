import path from 'node:path';
import ts from 'typescript';
import prettier from 'prettier';
import { FunctionOptions, isWrapper, outerExpression, selectFunctions } from './functionKinds';

export interface RefactorOptions extends FunctionOptions {
  /** Preserve contextual typing in JavaScript checked by a TypeScript project. */
  checkJs?: boolean;
}

type Helper = ts.FunctionDeclaration | ts.VariableStatement;
type InlineFunction = ts.FunctionExpression | ts.ArrowFunction;
type Move = { node: Helper | InlineFunction; replacement?: string };
type Selector = ReturnType<typeof selectFunctions>;

function isDirective(
  statement: ts.Statement,
): statement is ts.ExpressionStatement & { expression: ts.StringLiteral } {
  return ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
}

function hasUseStrict(block: ts.SourceFile | ts.Block): boolean {
  for (const statement of block.statements) {
    if (!isDirective(statement)) break;
    // Escapes are decoded in .text, but only the literal spelling enables strict mode.
    const raw = statement.expression.getText();
    if (raw === '"use strict"' || raw === "'use strict'") return true;
  }
  return false;
}

// Only lift declarations directly in a function body. A block declaration can
// have conditional initialization or different bindings in sloppy scripts.
function helperName(node: Helper, selected: Selector): ts.Identifier | undefined {
  if (!ts.isBlock(node.parent) || !ts.isFunctionLike(node.parent.parent)) return;
  // Removing a declaration must not turn a later string into a directive.
  const statements = node.parent.statements;
  const next = statements[statements.indexOf(node) + 1];
  if (next && isDirective(next)) return;
  // Even a direct generator call exposes the function's prototype through
  // its iterator. Keep that prototype local to each enclosing invocation.
  if (ts.isFunctionDeclaration(node))
    return node.body && !node.asteriskToken && selected(node) ? node.name : undefined;
  const { flags, declarations } = node.declarationList;
  // 'await using' shares the const bit but has per-invocation disposal semantics.
  if ((flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const || declarations.length !== 1)
    return;
  const { name, initializer } = declarations[0];
  if (!ts.isIdentifier(name) || !initializer) return;
  let fn = initializer;
  while (isWrapper(fn)) fn = fn.expression;
  if (
    (ts.isArrowFunction(fn) || (ts.isFunctionExpression(fn) && !fn.asteriskToken)) &&
    selected(fn)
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

/** @internal Resolve the binding of a shorthand name, but not its default initializer. */
export function symbolOf(checker: ts.TypeChecker, id: ts.Identifier) {
  // In ({ value = fallback } = obj), only value is the shorthand name.
  return ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
}

function isDirectCall(id: ts.Identifier) {
  const callee = outerExpression(id);
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

function needsEnclosingType(
  checker: ts.TypeChecker,
  ref: ts.Symbol,
  id: ts.Identifier,
  checked: boolean,
) {
  if (!(ref.flags & ts.SymbolFlags.Variable)) return false;
  const declared = checker.getTypeOfSymbolAtLocation(ref, id.getSourceFile());
  // An unresolved call or imported type can obscure a union behind 'any'.
  if (checked && declared.flags & ts.TypeFlags.Any) return true;
  if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id) {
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
const unknownKey = Symbol('computed property');

function propertyKey(key: ts.Expression) {
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : unknownKey;
}

function accessedProperty(node: ts.Node) {
  // Both "const { key: x } = obj" and "({ key: x } = obj)" read a property.
  if (
    (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) ||
    ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ts.isBinaryExpression(node.parent.parent) &&
      node.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.parent.parent.left === node.parent)
  ) {
    const key = ts.isBindingElement(node) ? node.propertyName ?? node.name : node.name;
    if (ts.isComputedPropertyName(key)) return propertyKey(key.expression);
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
  }
  if (!ts.isExpression(node)) return;
  const access = node.parent;
  if (ts.isPropertyAccessExpression(access) && access.expression === node) {
    return access.name.text;
  }
  if (ts.isElementAccessExpression(access) && access.expression === node) {
    return propertyKey(access.argumentExpression);
  }
}

// The CommonJS wrapper supplies names outside the standard libraries.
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
  // Include ambient globals even in modules. Emitted code can use them
  // implicitly, e.g. Object.defineProperty in a CommonJS export prologue.
  if (checker.resolveName(name.text, node.getSourceFile(), ts.SymbolFlags.Value, false))
    return false;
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
function dependenciesOf(
  node: Helper | InlineFunction,
  checker: ts.TypeChecker,
  checked: boolean,
): Set<ts.Symbol> | undefined {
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
      // An ambient binding outside this file may have been narrowed by an
      // enclosing guard. Without its declaration we cannot prove otherwise.
      if (checked && !ref) return true;
      // A named function expression has a second, private self-binding.
      if (
        ref?.valueDeclaration &&
        ts.isFunctionExpression(ref.valueDeclaration) &&
        ref.valueDeclaration.name !== child &&
        !isDirectCall(child)
      )
        return true;
      if (
        ref?.declarations?.some(
          (d) => d.getSourceFile() !== source || d.pos < node.pos || d.end > node.end,
        )
      ) {
        if (checker.resolveName(child.text, source, ref.flags, false) !== ref) {
          required.add(ref);
        } else if (needsEnclosingType(checker, ref, child, checked)) {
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

// An anonymous function used directly as a callee cannot escape as a callback.
// Only skip parentheses here. Type assertions can supply contextual types.
function canLiftIife(fn: InlineFunction, checked: boolean, checker: ts.TypeChecker) {
  if (fn.name || fn.asteriskToken) return false;
  let callee: ts.Expression = fn;
  while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
  const call = callee.parent;
  if (!ts.isCallExpression(call) || call.expression !== callee) return false;
  // Parameters can infer types from call arguments, and the result can inherit
  // a contextual type (e.g. a discriminated union) from the surrounding code.
  if (checked && fn.parameters.some((param) => !param.type)) return false;
  if (checked && !fn.type && checker.getContextualType(call)) return false;
  return !!ts.findAncestor(call, ts.isFunctionLike);
}

function findHelpers(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  selected: Selector,
  checkJs: boolean,
): Move[] {
  const names = new Map<string, ts.Identifier[]>();
  const candidates = new Map<Helper, ts.Identifier>();
  const iifes: InlineFunction[] = [];
  const isModule = ts.isExternalModule(source);
  const strict = isModule || hasUseStrict(source);
  const canHaveImportCycle = source.statements.some(importsAtRuntime);
  const checked =
    checkJs || !(source.flags & ts.NodeFlags.JavaScriptFile) || /@ts-check\b/.test(source.text);
  const globalProperties = new Set<string>();
  let dynamicScope = false;

  function canReadBindings(name: string | undefined) {
    return name === 'eval' || (!isModule && name === 'Function');
  }

  function changesScope(node: ts.Node) {
    return ts.findAncestor(
      node.parent,
      (parent) =>
        ts.isModuleDeclaration(parent) ||
        (!strict && (ts.isClassLike(parent) || (ts.isBlock(parent) && hasUseStrict(parent)))),
    );
  }

  function collect(node: ts.Node) {
    // Check properties even when saved for later. In sloppy code a callee
    // can also reveal a directly called helper's identity through .caller.
    const key = accessedProperty(node);
    if (
      ts.isWithStatement(node) ||
      (!isModule && (key === 'constructor' || key === unknownKey)) ||
      (!strict && key === 'caller') ||
      (typeof key === 'string' && canReadBindings(key))
    )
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
      if (typeof key !== 'string' || globalObjects.has(key)) dynamicScope = true;
      else globalProperties.add(key);
    }
    if (ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) {
      const name = helperName(node, selected);
      if (name && !changesScope(node)) candidates.set(node, name);
    } else if (
      !canHaveImportCycle &&
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      selected(node) &&
      canLiftIife(node, checked, checker) &&
      !changesScope(node)
    ) {
      iifes.push(node);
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
    const required = dependenciesOf(node, checker, checked);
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
  const moves: Move[] = Array.from(movable.values(), ({ helper }) => ({ node: helper }));
  let suffix = 0;
  for (const node of iifes) {
    const required = dependenciesOf(node, checker, checked);
    if (!required || Array.from(required).some((ref) => !movable.has(ref))) continue;
    let replacement: string;
    do {
      replacement = `anonymousHelper${++suffix}`;
    } while (names.has(replacement) || globalProperties.has(replacement));
    moves.push({ node, replacement });
  }
  return moves.sort((a, b) => a.node.pos - b.node.pos);
}

function endWithComments(text: string, end: number) {
  const trailing = ts.getTrailingCommentRanges(text, end);
  return trailing ? trailing[trailing.length - 1].end : end;
}

function lift(source: ts.SourceFile, ordered: Move[]): string {
  const { text } = source;
  const moved = new Map<ts.Node, string>();
  let index = 0;

  // Source order puts children immediately after their parent. Cut by
  // source position so identical strings, comments and JSX text are untouched.
  function cut(start: number, end: number): string {
    let result = '';
    while (index < ordered.length && ordered[index].node.end <= end) {
      const { node: helper, replacement } = ordered[index++];
      if (replacement) {
        // Keep the call and its arguments in place, including their evaluation order.
        const from = helper.getStart(source);
        result += text.slice(start, from) + replacement;
        moved.set(helper, `const ${replacement} = ${cut(from, helper.end)};`);
        start = helper.end;
        continue;
      }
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
    ...ordered
      .filter(({ node }) => !ts.isFunctionDeclaration(node))
      .map(({ node }) => moved.get(node)),
    body,
    ...ordered
      .filter(({ node }) => ts.isFunctionDeclaration(node))
      .map(({ node }) => moved.get(node)),
  ].join('\n\n');
}

// Reuse only TypeScript's built-in declarations. Never cache user source or
// follow imports and triple-slash paths from the supplied string.
const libraries = new Map<string, ts.SourceFile>();

// TypeScript reports these JavaScript syntax errors during binding/checking.
// Ignore conflicts with external declarations such as the DOM's global name.
function invalidBinding(error: ts.Diagnostic, source: ts.SourceFile) {
  if (error.code === 1347) return true; // "use strict" with non-simple parameters
  return error.code === 2451 && !error.relatedInformation?.some((d) => d.file !== source);
}

/** @internal Shared in-memory parser for the snippet and full-file APIs. */
export function parseSource(
  code: string,
  fileName = 'input.ts',
  { prefix = '', refactor = false }: { prefix?: string; refactor?: boolean } = {},
) {
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(fileName)) {
    throw new Error('Expected a JavaScript or TypeScript source file.');
  }
  const source = ts.createSourceFile(
    path.basename(fileName),
    prefix + code,
    ts.ScriptTarget.Latest,
    true,
  );
  const options: ts.CompilerOptions = {
    allowJs: true,
    checkJs: refactor,
    jsx: ts.JsxEmit.Preserve,
    noLib: !refactor,
    noResolve: true,
    strictNullChecks: true,
    target: ts.ScriptTarget.ESNext,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const libDir = path.dirname(ts.getDefaultLibFilePath(options));
  const program = ts.createProgram([source.fileName], options, {
    ...host,
    getSourceFile(name, target) {
      if (name === source.fileName) return source;
      if (
        !refactor ||
        path.dirname(name) !== libDir ||
        !/^lib\..+\.d\.ts$/.test(path.basename(name))
      )
        return;
      const cached = libraries.get(name);
      if (cached) return cached;
      const lib = host.getSourceFile(name, target);
      if (lib) libraries.set(name, lib);
      return lib;
    },
    fileExists: (name) => name === source.fileName,
    readFile: (name) => (name === source.fileName ? source.text : undefined),
  });
  const error =
    program.getSyntacticDiagnostics(source)[0] ??
    (refactor && program.getSemanticDiagnostics(source).find((d) => invalidBinding(d, source)));
  if (error) {
    const { line, character } = source.getLineAndCharacterOfPosition(error.start ?? 0);
    const column = character + 1 - (line === 0 ? prefix.length : 0);
    throw new SyntaxError(
      `${fileName}:${line + 1}:${column} ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`,
    );
  }

  return { source, program };
}

/** Lift independent helpers in a complete file. Only selected, safe helpers can move. */
export function extractFunctions(code: string, options?: RefactorOptions): Promise<string>;
export function extractFunctions(
  code: string,
  fileName?: string,
  options?: Omit<RefactorOptions, 'fileName'>,
): Promise<string>;
export async function extractFunctions(
  code: string,
  fileOrOptions: string | RefactorOptions = 'input.ts',
  options: Omit<RefactorOptions, 'fileName'> = {},
): Promise<string> {
  const { fileName = 'input.ts', ...selection } =
    typeof fileOrOptions === 'string' ? { ...options, fileName: fileOrOptions } : fileOrOptions;
  const selected = selectFunctions(selection);
  const { source, program } = parseSource(code, fileName, { refactor: true });
  const helpers = findHelpers(source, program.getTypeChecker(), selected, !!selection.checkJs);
  if (!helpers.length) return code;
  return prettier.format(lift(source, helpers), {
    filepath: fileName,
    embeddedLanguageFormatting: 'off',
  });
}
