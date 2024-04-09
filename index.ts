import path from 'path';
import ts from 'typescript';
import {FunctionDeclaration, Project, SourceFile} from "ts-morph";
import cloneDeep from 'lodash/cloneDeep';

// let varDeclarations = nextFunction.getVariableDeclarations();

type FunctionStackType = SourceFile | FunctionDeclaration;

function getFunctionsList(nextFunction: FunctionStackType): FunctionStackType[] {
    let functionsList: FunctionStackType[] = [];
    let functionStack: FunctionStackType[] = [nextFunction];
    while (functionStack.length > 0) {
        const nextFunction: FunctionStackType | undefined = functionStack.pop();
        if (nextFunction) {
            let nextFunctionStr = nextFunction.getFullText();
            const subFunctions = nextFunction.getFunctions();
            if (subFunctions.length > 0) {
                for (const subFunction of subFunctions) {
                    functionStack.push(subFunction);
                    nextFunctionStr = nextFunctionStr.replace(subFunction.getFullText().trim(), '//Cutout');
                }
                console.log(`${nextFunctionStr} \n`);
            } else {
                functionsList.push(nextFunction);
            }
        }
    }
    return functionsList;
}

function main() {
    const componentName = process.argv[2];
    if (!componentName) {
        console.log('Usage: npm run reactfuncout <ComponentName>');
        process.exit(1);
    }
    const componentPath = path.resolve(__dirname, `${componentName}`);
    const project = new Project({
        compilerOptions: {
            target: ts.ScriptTarget.ES5,
            module: ts.ModuleKind.CommonJS,
        },
    });
    const sourceFile = project.addSourceFileAtPath(componentPath);
    const functionsList = getFunctionsList(sourceFile);
    console.log('PARSING COMPLETE');
    // functionsList.forEach((nextFunction: FunctionStackType) => console.log(nextFunction.getFullText()));
}

main();