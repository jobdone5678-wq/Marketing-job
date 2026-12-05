import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

/** Loads and executes a TypeScript module inside an isolated VM context for unit/route tests. */
export function loadRouteModule(repoRelativePath, dependencies) {
  const fileUrl = new URL(`../../${repoRelativePath}.ts`, import.meta.url);
  const source = readFileSync(fileUrl, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInNewContext(transpiled, {
    exports,
    Response,
    Request,
    URL,
    File,
    AbortSignal,
    process,
    console,
    Buffer,
    require: (name) => dependencies[name],
  });
  return exports;
}
