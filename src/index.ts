import path from 'path';
import ts from 'typescript';
import {FunctionDeclaration, Project, SourceFile} from "ts-morph";
import * as fs from "node:fs";
import prettier from 'prettier';


type FunctionStackType = SourceFile | FunctionDeclaration;

function getFunctionsList(nextFunction: FunctionStackType): string[] {
    let functionsList: string[] = [];
    let functionStack: FunctionStackType[] = [nextFunction];
    while (functionStack.length > 0) {
        const nextFunction: FunctionStackType | undefined = functionStack.pop();
        if (nextFunction) {
            let nextFunctionStr = nextFunction.getFullText();
            const subFunctions = nextFunction.getFunctions();
            if (subFunctions.length > 0) {
                for (const subFunction of subFunctions) {
                    functionStack.push(subFunction);
                    nextFunctionStr = nextFunctionStr.replace(subFunction.getFullText(), '');
                }
                nextFunctionStr !== '' && functionsList.push(nextFunctionStr.trim());
            } else {
                functionsList.push(nextFunction.getFullText().trim());
            }
        }
    }
    return functionsList;
}

async function writeToFile(filePath: string, data: string[]) {
    const joinedData = await prettier.format(data.join('\n\n'), {parser: 'babel'});
    // const joinedData = data.join(';');
    fs.writeFileSync(filePath, joinedData);
}

async function main() {
    const componentName: string = process.argv[2];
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
    const sourceFile: SourceFile = project.addSourceFileAtPath(componentPath);
    console.log(`Parsing file ${componentName}`);
    const functionsList: string[] = getFunctionsList(sourceFile);
    functionsList.forEach((nextFunction: string) => console.log(nextFunction));
    await writeToFile(`./generated/${componentName}.ts`, functionsList);
    console.info('WRITING COMPLETE');
}

main();