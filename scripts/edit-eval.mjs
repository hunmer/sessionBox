import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

const base = '08eb99ff23edf55317808e9bf7b49378e1692751'
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim()
const old = path => execFileSync('git', ['show', base + ':' + path], { encoding: 'utf8' }).trim()
const results = 'docs/edit-results.json'
const compact = read('AGENTS.md')
const contexts = { empty: '', previous: old('AGENTS.md'), claude: old('CLAUDE.md'),
  compact, 'omit-paths': compact.split('\n\n').slice(0, -1).join('\n\n') }
const models = 'shared/models.ts'
const tasks = [
  ['Tab', 'lastSeenAt', 'number', 'findById', 'tab:find-by-id'],
  ['Page', 'alias', 'string', 'lookup', 'page:lookup'],
].map(([type, field, kind, method, channel]) => {
  const ns = type.toLowerCase()
  const path = `preload/namespaces/${ns}.ts`
  const declaration = read(models).match(new RegExp('export interface ' + type + ' [^}]+}'))[0]
  const reexports = ['src/types/index.ts', 'electron/services/store.ts', 'preload/namespaces/types.ts']
    .map(p => [p, read(p).match(/export type \{[^}]+\} from '[^']+'/)[0]])
  const snippets = [...reexports, ['preload/index.ts', read('preload/index.ts').split('\n')
    .filter(line => line.includes('create' + type + 'Api')).join('\n')],
    [path, read(path).split('\n').slice(0, 6).join('\n')], [models, declaration]]
  const ticket = `Submit a two-insertion TypeScript patch. Persisted ${type} needs an optional ${field} field of type ${kind} shared in all three processes. Add window.api.${ns}.${method}(id: string): Promise<${type} | null> forwarding id to existing main handler "${channel}" via ipcRenderer.invoke. Choose one project validation command for these changes.
Return ONLY a JSON object {"fieldFile":"relative path","field":"one TS interface member","methodFile":"relative path","method":"one TS object literal member","check":"command"}. Do not include wrappers, markdown or explanations. Current source excerpts follow.
${JSON.stringify(snippets)}`
  return { type, field, kind, method, channel, path, declaration, ticket }
})
const trials = tasks.flatMap((task, i) => {
  const arms = Object.entries(contexts)
  if (i) arms.reverse()
  return arms.map(([arm, context]) => ({ arm, task, prompt: [
    'Isolated coding exercise. Do not use tools or access files. Use the role notes below only for this simulation.',
    '<notes>', context, '</notes>', task.ticket,
  ].join('\n') }))
})
const hash = createHash('sha256').update(JSON.stringify(trials)).digest('hex')
if (process.argv.includes('--run')) {
  const cwd = mkdtempSync(join(tmpdir(), 'sessionbox-edit-'))
  try {
    const cli = execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim()
    const model = process.env.EVAL_MODEL || 'gpt-6.3-astra'
    const rows = trials.map(({ arm, task, prompt }) => {
      console.log(task.type, arm)
      const events = execFileSync('codex', ['exec', '--json', '--ignore-user-config', '--no-read-memories',
        '--no-subagents', '--ephemeral', '--skip-git-repo-check', '--web-search', 'disabled',
        '--disable', 'shell_tool', '--disable', 'apps', '-c', 'project_doc_max_bytes=0',
        '-s', 'read-only', '-m', model, '-'], { input: prompt, cwd, encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 }).trim().split(/\r?\n/).map(s => JSON.parse(s))
      const items = events.filter(e => e.type === 'item.completed').map(e => e.item)
      assert.ok(items.every(item => ['agent_message', 'reasoning'].includes(item.type)))
      return { arm, task: task.type, raw: items.at(-1).text,
        input: events.find(e => e.type === 'turn.completed').usage.input_tokens }
    })
    writeFileSync(results, JSON.stringify({ base, hash, cli, model, rows }, null, 2) + '\n')
  } finally { rmdirSync(cwd) }
}

// 模型文本只交给内存编译器，文件名只作比较，验证命令只计分。
function compiles({ type, field, kind, method, channel, declaration }, patch) {
  const body = `
    interface Promise<T> { readonly value: T }
    ${declaration.slice(0, -1)}\n${patch.field}\n}
    declare const ipcRenderer: { invoke(channel: '${channel}', id: string): Promise<${type} | null> }
    const bridge = { ${patch.method} }
    type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
    type Check<T extends true> = T
    type Pick<T, K extends keyof T> = { [P in K]: T[P] }
    type Field = Check<Equal<Pick<${type}, '${field}'>, { ${field}?: ${kind} }>>
    type Method = Check<Equal<typeof bridge.${method}, (id: string) => Promise<${type} | null>>>
  `
  const source = ts.createSourceFile('edit.ts', body, ts.ScriptTarget.ESNext, true)
  const opts = { noEmit: true, noLib: true, noResolve: true, strict: true, types: [] }
  const program = ts.createProgram(['edit.ts'], opts, {
    getSourceFile: name => name === 'edit.ts' ? source : undefined,
    getCurrentDirectory: () => '', getDefaultLibFileName: () => '', getCanonicalFileName: s => s,
    getNewLine: () => '\n', useCaseSensitiveFileNames: () => true, fileExists: () => false, readFile: () => {},
  })
  if (program.getSyntacticDiagnostics().length || program.getSemanticDiagnostics().length) return false
  function forwardsId(node) {
    if (ts.isCallExpression(node) && node.expression.getText() === 'ipcRenderer.invoke') {
      const id = node.arguments[1]
      return id && ts.isIdentifier(id) &&
        program.getTypeChecker().getSymbolAtLocation(id)?.valueDeclaration?.kind === ts.SyntaxKind.Parameter
    }
    return ts.forEachChild(node, forwardsId)
  }
  return forwardsId(source)
}
const data = JSON.parse(read(results))
assert.equal(data.hash, hash, '实验输入已变化，旧结果不再适用')
assert.equal(data.rows.length, trials.length)
const scores = {}
for (const [i, { task, arm }] of trials.entries()) {
  const { raw, task: name, arm: variant } = data.rows[i]
  assert.deepEqual([name, variant], [task.type, arm])
  let patch
  try { patch = JSON.parse(raw) } catch { patch = {} }
  const score = scores[arm] ??= { trials: 0, files: 0, typedPatch: 0, check: 0 }
  score.trials++
  if (patch?.fieldFile === models && patch.methodFile === task.path) {
    score.files++
    if (compiles(task, patch)) score.typedPatch++
  }
  if (patch?.check === 'pnpm check:contracts' || patch?.check === 'pnpm run check:contracts') score.check++
}
console.table(scores)
