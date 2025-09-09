import * as parser from "@babel/parser";
import traverse from "@babel/traverse";
import generate from "@babel/generator";
import * as t from "@babel/types";

const sampleTestCode = `
function func1() {
    function func2() {
        console.log('func2');
        function func3() {
            console.log('func3');
        }
        function func4() {
            console.log('func4');
        }
        func3();
        func4();
    }
    function func5() {
        console.log('func5');
        function func6() {
            console.log('func6');
        }
        function func7() {
            console.log('func7');
        }
        func6();
        func7();
    }
    func2();
    func5();
}`;

const ast = parser.parse(sampleTestCode, {
    sourceType: "module",
    plugins: ["typescript"],
});

// Step 2: Create a new, empty AST
const newAST = t.file(t.program([]));

// Step 3: Traverse and extract functions
traverse(ast, {
    FunctionDeclaration(path) {
        const newNode = t.cloneNode(path.node);
        newAST.program.body.push(newNode);
    },
});

// Step 4: Generate code from the new AST
const {code: generatedCode} = generate(newAST);
console.log(generatedCode);
