import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = '08eb99ff23edf55317808e9bf7b49378e1692751'
const candidate = '95122c63dfafd57bc510a1d1441f8a4e4f542d0b'
export const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim()
export const old = (path, rev = base) => execFileSync('git', ['show', rev + ':' + path], { encoding: 'utf8' }).trim()
export const compact = path => old(path, candidate)
export const repoArms = {
  empty: '', previous: old('AGENTS.md'), claude: old('CLAUDE.md'),
  compact: compact('AGENTS.md'), final: read('AGENTS.md'),
}

function sample(cwd, prompt, model, patch) {
  const options = patch ? ['--disable', 'shell_tool', '--disable', 'apps'] : []
  const events = execFileSync('codex', ['exec', '--json', '--ignore-user-config', '--no-read-memories',
    '--no-subagents', '--ephemeral', '--skip-git-repo-check', '--web-search', 'disabled',
    ...options, '-c', 'project_doc_max_bytes=0', '-s', 'read-only', '-m', model, '-'], {
    cwd, input: prompt, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 90000,
  }).trim().split(/\r?\n/).map(line => JSON.parse(line))
  const items = events.filter(event => event.type === 'item.completed').map(event => event.item)
  assert.ok(items.every(item => ['agent_message', 'reasoning'].includes(item.type)), '非独立样本，有工具调用')
  return { raw: items.at(-1).text, input: events.find(e => e.type === 'turn.completed').usage.input_tokens }
}

const digest = trials => createHash('sha256').update(JSON.stringify(trials)).digest('hex')

export function evaluate(file, trials) {
  const hash = digest(trials)
  if (process.argv.includes('--run')) {
    const cwd = mkdtempSync(join(tmpdir(), 'sessionbox-eval-'))
    try {
      const cli = execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim()
      const model = process.env.EVAL_MODEL || 'gpt-6.3-astra'
      const rows = trials.map(({ role, round, arm, prompt, task }) => {
        console.log(role ?? task.type, round ?? '', arm)
        const { raw, input } = sample(cwd, prompt, model, !!task)
        return task ? { arm, task: task.type, raw, input } : [role, round, arm, JSON.parse(raw), input]
      })
      const header = JSON.stringify({ base, candidate, hash, cli, model }, null, 2).slice(0, -2)
      writeFileSync(file, header + ',\n  "rows": [\n    ' + rows.map(row => JSON.stringify(row)).join(',\n    ') + '\n  ]\n}\n')
    } finally { rmdirSync(cwd) }
  }
  const data = JSON.parse(read(file))
  assert.equal(data.base, base)
  assert.equal(data.candidate, candidate)
  assert.equal(data.hash, hash, '实验输入已变化，旧结果不再适用')
  assert.equal(data.rows.length, trials.length)
  return data
}
