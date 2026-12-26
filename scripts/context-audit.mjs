import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) ?? '08eb99ff23edf55317808e9bf7b49378e1692751'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
const groups = [
  ['repo', /(^|\/)(AGENTS(?:\.override)?|CLAUDE|GEMINI|copilot-instructions)\.md$/i],
  ['skills', /(^|\/)(SKILL\.md|(?:\.\w+\/)?skills\/.*\.md)$/i],
  ['rules', /(^|\/)(\.cursorrules|\.cursor\/rules\/.*|\.windsurfrules|.*\.mdc|.*\.instructions\.md)$/i],
  ['index', /(^|\/)claude\/.*\.md$|^\.claude\/index\.json$/],
  ['evidence', /^docs\/context-audit\.md$/],
  ['spec', /^(DESIGN|eslint-report|docs\/.*|plans\/.*|\.zcode\/plans\/.*)\.md$/],
  ['handoff', /\/(HANDOFF|MV3-API-INVENTORY)\.md$/],
  ['manual', /(^|\/)(README|CHANGELOG|LICENSE[^/]*)\.md$/i],
  ['runtime', /^src\/lib\/agent\/system-prompt\.ts$/],
  ['review', /\.(mdx?|markdown|rst|adoc)$/i],
]
function inventory(list, label, read) {
  const summary = Object.fromEntries(groups.map(([name]) => [name, { files: 0, bytes: 0 }]))
  for (const path of list.split('\0').filter(Boolean)) {
    const group = groups.find(([, re]) => re.test(path))?.[0]
    if (!group) continue
    const content = read(path)
    if (content === undefined) continue
    summary[group].files++
    const bytes = Buffer.byteLength(content.replaceAll('\r\n', '\n'))
    summary[group].bytes += bytes
    if (process.argv.includes('--files') || group === 'review') console.log(label, group, bytes, path)
  }
  return summary
}

const before = inventory(git('ls-tree', '-rz', '--name-only', base), base, path => git('show', base + ':' + path))
const after = inventory(git('ls-files', '-coz', '--exclude-standard'), 'worktree',
  path => existsSync(path) ? readFileSync(path, 'utf8') : undefined)
console.table(Object.fromEntries(groups.map(([key]) => [key, {
  before: before[key].files, after: after[key].files,
  bytesBefore: before[key].bytes, bytesAfter: after[key].bytes,
}])))
