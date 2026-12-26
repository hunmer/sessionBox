import { readFileSync } from 'node:fs'
import ts from 'typescript'

// 与 tab-performance.test.mjs 一样执行真实 TS，按需替换进程、存储及浏览器边界。
export function load(file, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const exports = {}
  const run = new Function('require', 'exports', ...Object.keys(globals), outputText)
  run(id => dependencies[id] ?? {}, exports, ...Object.values(globals))
  return exports
}
