import {
  ArrowFunction,
  FunctionDeclaration,
  FunctionExpression,
  GetAccessorDeclaration,
  MethodDeclaration,
  Node,
  PropertyAssignment,
  PropertyDeclaration,
  SetAccessorDeclaration,
  SourceFile,
  SyntaxKind,
  VariableDeclaration,
  VariableStatement,
  Project,
} from 'ts-morph';
import prettier from 'prettier';

// Public extraction options
export interface ExtractOptions {
  dedupe?: boolean;              // default true
  includeWrapperReturns?: boolean; // future flag (currently always on)
  format?: boolean;              // run prettier on resulting function strings
  prettierParser?: string;       // override parser
}

// Internal utility types
type FunctionStackType = SourceFile | FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration;

function isFunctionLikeNode(node: Node): node is FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration {
  return (
    Node.isFunctionDeclaration(node) ||
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isMethodDeclaration(node)
  );
}

function deriveAnonymousName(fn: ArrowFunction | FunctionExpression): string {
  const varDecl = fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  if (varDecl && varDecl.getInitializer() === fn) return varDecl.getName();
  const propAssign = fn.getFirstAncestorByKind(SyntaxKind.PropertyAssignment);
  if (propAssign && (propAssign as PropertyAssignment).getInitializer() === fn) return (propAssign as PropertyAssignment).getNameNode().getText();
  const propDecl = fn.getFirstAncestorByKind(SyntaxKind.PropertyDeclaration) as PropertyDeclaration | undefined;
  if (propDecl && propDecl.getInitializer() === fn) return propDecl.getName();
  const methodDecl = fn.getFirstAncestorByKind(SyntaxKind.MethodDeclaration) as MethodDeclaration | undefined;
  if (methodDecl && methodDecl.getBody() === fn.getBody()) return methodDecl.getName();
  const callExpr = fn.getFirstAncestorByKind(SyntaxKind.CallExpression);
  if (callExpr) {
    const args = callExpr.getArguments();
    const idx = args.indexOf(fn as any);
    let calleeName = 'callee';
    const expr = callExpr.getExpression();
    if (Node.isIdentifier(expr)) calleeName = expr.getText();
    else if (Node.isPropertyAccessExpression(expr)) calleeName = expr.getName();
    return `${calleeName}_arg${idx >= 0 ? idx : 0}`;
  }
  return Node.isArrowFunction(fn) ? 'anonymousArrow' : 'anonymousFunc';
}

function buildVariableFunctionRepresentation(decl: VariableDeclaration): string {
  const name = decl.getName();
  const init = decl.getInitializer();
  if (!init) return decl.getText();
  if (Node.isArrowFunction(init)) {
    const params = init.getParameters().map(p => p.getText()).join(', ');
    const body = init.getBody();
    if (Node.isBlock(body)) return `function ${name}(${params}) ${body.getText()}`;
    return `function ${name}(${params}) { return ${body.getText()}; }`;
  }
  if (Node.isFunctionExpression(init)) {
    const params = init.getParameters().map(p => p.getText()).join(', ');
    return `function ${name}(${params}) ${init.getBody().getText()}`;
  }
  return decl.getText();
}

function getNodePrintableText(node: FunctionStackType | VariableDeclaration): string {
  if (Node.isVariableDeclaration(node)) return buildVariableFunctionRepresentation(node);
  if (Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node)) {
    const name = (node as MethodDeclaration | GetAccessorDeclaration | SetAccessorDeclaration).getName();
    const params = (node as any).getParameters().map((p: any) => p.getText()).join(', ');
    const body = (node as any).getBody && (node as any).getBody();
    const isAsync = (node as any).isAsync && (node as any).isAsync() ? 'async ' : '';
    const genAsterisk = (node as any).isGenerator && (node as any).isGenerator() ? '*' : '';
    if (body) return `${isAsync}function ${genAsterisk}${name}(${params}) ${body.getText()}`;
    return (node as any).getText();
  }
  if (Node.isArrowFunction(node)) {
    const params = node.getParameters().map(p => p.getText()).join(', ');
    const body = node.getBody();
    const name = deriveAnonymousName(node);
    const asyncPrefix = (node as any).isAsync && (node as any).isAsync() ? 'async ' : '';
    if (Node.isBlock(body)) return `${asyncPrefix}function ${name}(${params}) ${body.getText()}`;
    return `${asyncPrefix}function ${name}(${params}) { return ${body.getText()}; }`;
  }
  if (Node.isFunctionExpression(node)) {
    const nameNode = node.getNameNode();
    const name = nameNode ? nameNode.getText() : deriveAnonymousName(node);
    const params = node.getParameters().map(p => p.getText()).join(', ');
    const body = node.getBody();
    const asyncPrefix = node.isAsync() ? 'async ' : '';
    const genAsterisk = node.isGenerator() ? '*' : '';
    return `${asyncPrefix}function ${genAsterisk}${name}(${params}) ${body.getText()}`;
  }
  if (Node.isFunctionDeclaration(node)) {
    const asyncPrefix = node.isAsync() ? 'async ' : '';
    const genAsterisk = node.isGenerator() ? '*' : '';
    const name = node.getName() || 'anonymousDecl';
    const params = node.getParameters().map(p => p.getText()).join(', ');
    const body = node.getBody();
    if (body) return `${asyncPrefix}function ${genAsterisk}${name}(${params}) ${body.getText()}`;
  }
  return (node as any).getFullText();
}

function extractBodyWithoutNested(fnNode: FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration, nested: (FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration | VariableDeclaration)[]): string {
  const body = (Node.isFunctionDeclaration(fnNode) || Node.isMethodDeclaration(fnNode) || Node.isFunctionExpression(fnNode) || Node.isArrowFunction(fnNode)) ? fnNode.getBody() : undefined;
  if (!body || !Node.isBlock(body)) return fnNode.getText();
  let bodyText = body.getFullText();
  for (const child of nested) {
    // Only remove if removal will not break syntax: standalone function declarations or class methods
    if (Node.isFunctionDeclaration(child)) {
      bodyText = bodyText.replace(child.getFullText(), '');
      continue;
    }
    if (Node.isMethodDeclaration(child)) {
      const parent = child.getParent();
      if (parent && Node.isClassDeclaration(parent)) {
        bodyText = bodyText.replace(child.getFullText(), '');
      }
      continue;
    }
    // Skip variable declarations (would yield invalid e.g. const x = ; )
    // Skip function/arrow expressions inside objects / variable initializers to preserve valid object literals
  }
  return bodyText;
}

function getImmediateNestedFunctionNodes(container: FunctionStackType | SourceFile): Array<FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration | VariableDeclaration> {
  const results: Array<FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration | VariableDeclaration> = [];
  let statements: Node[] = [];
  if (Node.isSourceFile(container)) statements = container.getStatements();
  else if (Node.isFunctionDeclaration(container) || Node.isMethodDeclaration(container)) {
    const body = container.getBody();
    if (body && Node.isBlock(body)) statements = body.getStatements();
  } else if (Node.isArrowFunction(container) || Node.isFunctionExpression(container)) {
    const body = container.getBody();
    if (body && Node.isBlock(body)) statements = body.getStatements();
  }
  for (const stmt of statements) {
    if (Node.isFunctionDeclaration(stmt)) { results.push(stmt); continue; }
    if (Node.isClassDeclaration(stmt)) {
      for (const member of stmt.getMembers()) {
        if (Node.isMethodDeclaration(member)) results.push(member);
        else if (Node.isPropertyDeclaration(member)) {
          const init = (member as PropertyDeclaration).getInitializer();
          if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) results.push(init as any);
        } else if (Node.isGetAccessorDeclaration(member) || Node.isSetAccessorDeclaration(member)) {
          const accessorBody = (member as any).getBody && (member as any).getBody();
          if (accessorBody) results.push(member as any);
        }
      }
      continue;
    }
    if (Node.isVariableStatement(stmt)) {
      const decls = (stmt as VariableStatement).getDeclarationList().getDeclarations();
      for (const decl of decls) {
        const init = decl.getInitializer();
        if (!init) continue;
        if (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) results.push(decl);
        else if (Node.isObjectLiteralExpression(init)) {
          for (const prop of init.getProperties()) {
            if (Node.isMethodDeclaration(prop)) results.push(prop);
            else if (Node.isPropertyAssignment(prop)) {
              const pInit = prop.getInitializer();
              if (pInit && (Node.isArrowFunction(pInit) || Node.isFunctionExpression(pInit))) results.push(pInit as any);
            }
          }
        } else if (Node.isCallExpression(init)) {
          const callee = init.getExpression();
          if (Node.isFunctionExpression(callee) || Node.isArrowFunction(callee)) results.push(callee as any);
          if (Node.isFunctionExpression(callee) || Node.isArrowFunction(callee)) {
            const body = callee.getBody();
            if (Node.isBlock(body)) {
              for (const ret of body.getDescendantsOfKind(SyntaxKind.ReturnStatement)) {
                const rExpr = ret.getExpression();
                if (rExpr && (Node.isArrowFunction(rExpr) || Node.isFunctionExpression(rExpr))) results.push(rExpr as any);
              }
            }
          }
        }
      }
      continue;
    }
    if (Node.isExpressionStatement(stmt)) {
      const expr = stmt.getExpression();
      if (Node.isCallExpression(expr)) {
        const inner = expr.getExpression();
        if (Node.isFunctionExpression(inner) || Node.isArrowFunction(inner)) results.push(inner as any);
        for (const arg of expr.getArguments()) {
          if (Node.isArrowFunction(arg) || Node.isFunctionExpression(arg)) results.push(arg as any);
        }
      } else if (Node.isBinaryExpression(expr)) {
        const right = (expr as any).getRight && (expr as any).getRight();
        if (right && (Node.isArrowFunction(right) || Node.isFunctionExpression(right))) results.push(right as any);
      }
    }
  }
  if (!Node.isSourceFile(container) && (Node.isFunctionDeclaration(container) || Node.isMethodDeclaration(container) || Node.isFunctionExpression(container) || Node.isArrowFunction(container))) {
    const body = (container as any).getBody && (container as any).getBody();
    if (body && Node.isBlock(body)) {
      for (const ret of body.getDescendantsOfKind(SyntaxKind.ReturnStatement)) {
        const rExpr = ret.getExpression();
        if (rExpr && (Node.isArrowFunction(rExpr) || Node.isFunctionExpression(rExpr))) {
          if (!results.includes(rExpr as any)) results.push(rExpr as any);
        }
      }
    }
  }
  return results;
}

function buildVariableFunctionRepresentationWithNestedRemoval(decl: VariableDeclaration, nested: (FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration | VariableDeclaration)[]): string {
  const name = decl.getName();
  const init = decl.getInitializer();
  if (!init || !(Node.isArrowFunction(init) || Node.isFunctionExpression(init))) return decl.getText();
  const asyncPrefix = (init as any).isAsync && (init as any).isAsync() ? 'async ' : '';
  const genAsterisk = Node.isFunctionExpression(init) && (init as FunctionExpression).isGenerator() ? '*' : '';
  const params = init.getParameters().map(p => p.getText()).join(', ');
  if (Node.isArrowFunction(init)) {
    const body = init.getBody();
    if (Node.isBlock(body)) {
      const cleanedBody = extractBodyWithoutNested(init, nested);
      return `${asyncPrefix}function ${name}(${params}) ${cleanedBody}`;
    }
    return `${asyncPrefix}function ${name}(${params}) { return ${body.getText()}; }`;
  }
  if (Node.isFunctionExpression(init)) {
    const cleanedBody = extractBodyWithoutNested(init, nested);
    return `${asyncPrefix}function ${genAsterisk}${name}(${params}) ${cleanedBody}`;
  }
  return decl.getText();
}

export function extractFunctionsFromSourceFile(root: SourceFile, options: ExtractOptions = {}): string[] {
  const { dedupe = true } = options;
  const functionsList: string[] = [];
  const stack: (FunctionStackType | SourceFile | VariableDeclaration)[] = [root];
  const seenStarts = new Set<number>();
  const coveredInitializerStarts = new Set<number>();
  const printableEntries: { start: number; text: string }[] = [];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let nested: (FunctionDeclaration | ArrowFunction | FunctionExpression | MethodDeclaration | VariableDeclaration)[] = [];
    let printable = '';

    if (Node.isVariableDeclaration(current)) {
      const init = current.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
        nested = getImmediateNestedFunctionNodes(init as any);
        printable = buildVariableFunctionRepresentationWithNestedRemoval(current, nested).trim();
        coveredInitializerStarts.add(init.getStart());
      } else {
        printable = getNodePrintableText(current).trim();
      }
    } else {
      nested = getImmediateNestedFunctionNodes(current as FunctionStackType | SourceFile);
      if (!Node.isSourceFile(current) && isFunctionLikeNode(current)) {
        const body = (current as any).getBody && (current as any).getBody();
        if (body && Node.isBlock(body)) {
          const cleanedBody = extractBodyWithoutNested(current as any, nested);
          const params = (current as any).getParameters().map((p: any) => p.getText()).join(', ');
          const asyncPrefix = (current as any).isAsync && (current as any).isAsync() ? 'async ' : '';
          const genAsterisk = (current as any).isGenerator && (current as any).isGenerator() ? '*' : '';
          let name = (current as any).getName && (current as any).getName();
          if (!name) name = deriveAnonymousName(current as any);
          printable = `${asyncPrefix}function ${genAsterisk}${name}(${params}) ${cleanedBody}`.trim();
        } else {
          printable = getNodePrintableText(current as any).trim();
        }
      }
    }

    if (printable) {
      const keyNode: any = current;
      const start = keyNode.getStart ? keyNode.getStart() : -1;
      if (start >= 0 && (!dedupe || !seenStarts.has(start))) {
        printableEntries.push({ start, text: printable });
        seenStarts.add(start);
      }
    }
    for (const child of nested) stack.push(child);
  }

  // Second pass include missed nodes
  root.forEachDescendant(desc => {
    let include = false;
    if (
      Node.isFunctionDeclaration(desc) ||
      Node.isFunctionExpression(desc) ||
      Node.isArrowFunction(desc) ||
      Node.isMethodDeclaration(desc) ||
      Node.isGetAccessorDeclaration(desc) ||
      Node.isSetAccessorDeclaration(desc)
    ) include = true;
    else if (Node.isVariableDeclaration(desc)) {
      const init = desc.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) include = true;
    }
    if (!include) return undefined;
    const start = (desc as any).getStart && (desc as any).getStart();
    if (typeof start !== 'number') return undefined;
    if ((Node.isArrowFunction(desc) || Node.isFunctionExpression(desc)) && coveredInitializerStarts.has(start)) return undefined;
    if (Node.isArrowFunction(desc) || Node.isFunctionExpression(desc)) {
      const parentVar = desc.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
      if (parentVar && parentVar.getInitializer() === desc) return undefined;
      const propDecl = desc.getFirstAncestorByKind(SyntaxKind.PropertyDeclaration) as PropertyDeclaration | undefined;
      if (propDecl && propDecl.getInitializer() === desc && coveredInitializerStarts.has(start)) return undefined;
    }
    if (dedupe && seenStarts.has(start)) return undefined;
    let text = '';
    if (Node.isVariableDeclaration(desc)) text = getNodePrintableText(desc).trim();
    else if (isFunctionLikeNode(desc)) text = getNodePrintableText(desc as any).trim();
    if (text) {
      printableEntries.push({ start, text });
      seenStarts.add(start);
    }
    return undefined;
  });

  printableEntries.sort((a, b) => a.start - b.start);
  for (const entry of printableEntries) functionsList.push(entry.text);
  return functionsList;
}

export async function formatFunctions(list: string[], parser: string = 'babel-ts'): Promise<string[]> {
  return Promise.all(list.map(async fn => {
    try {
      return (await prettier.format(fn, { parser })).trim();
    } catch {
      // Fallback: return original unformatted snippet (trimmed)
      return fn.trim();
    }
  }));
}

export function extractFunctionsFromCode(code: string, options: ExtractOptions = {}): string[] {
  const project = new Project({ useInMemoryFileSystem: true });
  const sf = project.createSourceFile('temp.ts', code, { overwrite: true });
  return extractFunctionsFromSourceFile(sf, options);
}

export async function extractAndFormat(code: string, options: ExtractOptions = {}): Promise<string[]> {
  const list = extractFunctionsFromCode(code, options);
  if (options.format) {
    const parser = options.prettierParser || 'babel-ts';
    return formatFunctions(list, parser);
  }
  return list;
}
