import * as parser from '@babel/parser';
import traverse from '@babel/traverse';
import generate from '@babel/generator';
import * as t from '@babel/types';

// Step 1: Parse the original code
const originalCode = `const x = 10; function foo() { return x; }`;
const ast = parser.parse(originalCode, {
    sourceType: 'module',
    plugins: ['typescript'],
});

// Step 2: Create a new, empty AST
const newAST = t.file(t.program([]));

// Step 3: Traverse and extract functions
traverse(ast, {
    FunctionDeclaration(path) {
        const newNode = t.cloneNode(path.node);
        newAST.program.body.push(newNode);
    }
});

// Step 4: Generate code from the new AST
const { code: generatedCode } = generate(newAST);
console.log(generatedCode);