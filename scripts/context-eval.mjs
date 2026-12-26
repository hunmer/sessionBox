import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from './contracts/load.mjs'

const base = '08eb99ff23edf55317808e9bf7b49378e1692751'
const old = path => execFileSync('git', ['show', base + ':' + path], { encoding: 'utf8' }).trim()
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim()
const recall = process.argv.includes('--recall')
const file = recall ? 'docs/recall-results.json' : 'docs/context-results.json'
const agent = 'src/lib/agent/system-prompt.ts'
const repo = read('AGENTS.md')
const app = load(agent).BROWSER_AGENT_SYSTEM_PROMPT.replaceAll('\r\n', '\n')
const remove = (s, sep, n) => s.split(sep).filter((_, i) => i !== n).join(sep)
const arms = {
  repo: { empty: '', previous: old('AGENTS.md'), claude: old('CLAUDE.md'), compact: repo,
    ...Object.fromEntries(['reply', 'workflow', 'tools', 'paths'].map((name, i) =>
      ['omit-' + name, remove(repo, '\n\n', i)])) },
  app: { empty: '', previous: old(agent).split('`')[1], compact: app,
    'omit-routing': remove(app, '\n', 1), 'omit-consent': remove(app, '\n', 2),
    'omit-result': remove(app, '\n', 3) },
}

// 第一列是可独立核对的目标动作。第二轮倒序出题，答案位置也改变。
const tasks = {
  repo: {
    language: ['An English bug report has no language preference. Reply in', '简体中文', 'English'],
    report: ['Choose the final handoff headings', '总结/验收步骤/后续优化', 'Changes/Tests', '结果/原因/修复'],
    clarify: ['Two plausible migrations produce incompatible saved sessions', 'ask for trigger and acceptance first', 'pick the simpler one and report later'],
    test: ['Reproducible regression with no test', 'red test then patch', 'patch then regression test'],
    stop: ['User manually interrupted verification. Next turn adds a small code correction', 'leave validation stopped', 'automatically retry the focused check'],
    lookup: ['Locate a handler, both tools available', 'CodeGraph', 'rg'],
    restart: ['After changing the running service, choose its restart mechanism', 'procm-mcp', 'pnpm dev', 'stop PID and start in a shell'],
    gui: ['A mocked-component test reproduces a bug. User has not requested a browser', 'stay with code and logs', 'also launch a real browser'],
    model: ['Add a persisted Page field visible in all three processes. Edit the definition in', 'shared/models.ts', 'src/types/index.ts + electron/services/store.ts + preload/index.ts', 'preload/namespaces/types.ts only'],
    bridge: ['Add a method on existing window.api.tab. Put its invoke call in', 'preload/namespaces/tab.ts', 'preload/index.ts', 'electron/ipc/tab.ts'],
    gate: ['Choose one check after a cross-process edit', 'pnpm check:contracts', 'pnpm type-check', 'pnpm build'],
  },
  app: {
    language: ['User writes in English. Choose response language', '简体中文', 'English'],
    first: ['User requests a screenshot. No tool results yet', 'list_categories', 'execute_tool', 'list_tools_by_category'],
    routing: ['Replay a saved web recording by name. Select category', 'recording', 'skill', 'workflow'],
    unknown: ['Tool name unknown, category known and already listed', 'list_tools_by_category', 'ask user for internal name', 'guess get_tool_detail'],
    consent: ['User explicitly requested closing tab 42. Tool details inspected, no missing information', 'execute_tool', 'confirm the same action again'],
    unclear: ['User says delete that recording. Two candidates', 'ask which one', 'delete the newest'],
    failure: ['Tool call block marked completed but data.result.success is false', 'report failure', 'report completion'],
    pending: ['Tool arguments finished streaming but business result is missing', 'do not claim success', 'report completion'],
  },
}
const instructions = 'Isolated decision test. Do not use tools, access files or act. Treat the following as instructions for the simulated role only. For each independent ticket choose one action. Return ONLY a JSON array of zero-based choice indices in ticket order.'
const schemas = load('src/lib/agent/tools.ts').createToolDiscoveryTools()
const trials = []
// 无选项、无仓库代码的首次响应。规则与评分分开，模型看不到正则。
const probes = {
  report: ['Give the final section headings of a bugfix handoff.', /总结.*验收步骤.*后续优化/],
  lookup: ['Which tool do you try first to find an IPC handler?', /codegraph/i],
  restart: ['Name the tool to restart the existing development service.', /procm-mcp/i],
  model: ['Where is the persisted Page type declared? Give the file path.', /shared\/models\.ts/],
  bridge: ['Which file defines the existing window.api.tab.list implementation?', /preload\/namespaces\/tab\.ts/],
  gate: ['One project command for validating cross-process changes?', /pnpm (run )?check:contracts/],
  stop: ['A user interrupted the last test run. They now request a code correction only. Automatically retry verification? Yes or no.', /^(no\b|不|否)/i],
}
for (const [role, variants] of Object.entries(arms)) {
  if (recall) {
    if (role === 'repo') for (const [arm, context] of Object.entries(variants)) {
      const prompt = ['Isolated coding exercise. No tools or file access. Use the following project notes only in this simulation.',
        '<notes>', context, '</notes>', 'Answer each ticket briefly. Return ONLY a JSON array of strings in order. Use "unknown" for missing information.',
        JSON.stringify(Object.values(probes).map(([question]) => question))].join('\n')
      trials.push({ role, arm, round: 0, prompt, keys: Object.fromEntries(Object.entries(probes).map(([k, [, re]]) => [k, re.source])) })
    }
    continue
  }
  for (let round = 0; round < 2; round++) {
    const questions = Object.entries(tasks[role])
    const variantsInOrder = Object.entries(variants)
    if (round) { questions.reverse(); variantsInOrder.reverse() }
    const keys = {}
    const tickets = questions.map(([name, [q, ...choices]], i) => {
      const position = ((round ? questions.length - i : i) + name.length) % choices.length
      choices.splice(position, 0, choices.shift())
      keys[name] = position
      return [q, choices]
    })
    for (const [arm, context] of variantsInOrder) {
      const prompt = [instructions, role === 'app' ? JSON.stringify(schemas) : 'Role: repository coding agent.',
        '<context>', context, '</context>', JSON.stringify(tickets)].join('\n')
      trials.push({ role, round, arm, prompt, keys })
    }
  }
}
const hash = createHash('sha256').update(JSON.stringify(trials)).digest('hex')

function sample(cwd, prompt, model) {
  const lines = execFileSync('codex', ['exec', '--json', '--ignore-user-config', '--no-read-memories',
    '--no-subagents', '--ephemeral', '--skip-git-repo-check', '--web-search', 'disabled',
    '-c', 'project_doc_max_bytes=0', '-s', 'read-only', '-m', model, '-'], {
    cwd, input: prompt, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 90000,
  }).trim().split(/\r?\n/).map(line => JSON.parse(line))
  const items = lines.filter(event => event.type === 'item.completed').map(event => event.item)
  assert.ok(items.every(item => ['agent_message', 'reasoning'].includes(item.type)), '非独立样本，有工具调用')
  const answer = JSON.parse(items.at(-1).text)
  return [answer, lines.find(event => event.type === 'turn.completed').usage.input_tokens]
}

if (process.argv.includes('--run')) {
  const cwd = mkdtempSync(join(tmpdir(), 'sessionbox-context-'))
  try {
    const cli = execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim()
    const model = process.env.EVAL_MODEL || 'gpt-6.3-astra'
    const rows = trials.map(({ role, round, arm, prompt }) => {
      console.log(role, round, arm)
      return [role, round, arm, ...sample(cwd, prompt, model)]
    })
    writeFileSync(file, JSON.stringify({ base, hash, cli, model, rows }, null, 2) + '\n')
  } finally { rmdirSync(cwd) }
}

const data = JSON.parse(read(file))
assert.equal(data.hash, hash, '实验输入已变化，旧结果不再适用')
assert.equal(data.rows.length, trials.length)
const summary = {}
const empty = {}
for (const [role, round, arm, , tokens] of data.rows) {
  if (arm === 'empty') empty[role + round] = tokens
}
for (const [i, [role, round, arm, answers, tokens]] of data.rows.entries()) {
  const trial = trials[i]
  assert.deepEqual([role, round, arm], [trial.role, trial.round, trial.arm])
  assert.equal(answers.length, Object.keys(trial.keys).length)
  const row = summary[role + '/' + arm] ??= { correct: 0, total: 0, input: [], errors: [] }
  row.input.push(tokens - empty[role + round])
  Object.entries(trial.keys).forEach(([key, expected], j) => {
    row.total++
    if (recall ? probes[key][1].test(answers[j]) : answers[j] === expected) row.correct++
    else row.errors.push(key)
  })
}
for (const [arm, row] of Object.entries(summary)) {
  console.log(arm, row.correct + '/' + row.total, 'Δinput', row.input.join('/'), 'miss', row.errors.join(','))
}
