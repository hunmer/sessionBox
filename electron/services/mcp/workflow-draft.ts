import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { WorkflowCompletion, WorkflowField, WorkflowStep, WorkflowTarget } from '../../../shared/workflow'

/** 按会话和工作区隔离的内存草稿，不保留调用参数、快照或文件路径。 */
export interface WorkflowDraft {
  steps: WorkflowStep[]
  fields: WorkflowField[]
  error?: string
  saved?: { id: string; title: string; size: number; result?: string }
}

export function route(url: string) {
  const u = URL.parse(url)
  if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password) return ''
  const hashRoute = u.hash.startsWith('#/') ? u.hash.split('?')[0] : ''
  return u.origin + u.pathname + hashRoute
}

type Operation = { op: WorkflowStep['type']; key?: string; dy?: number; ms?: number }

export function recordStep(draft: WorkflowDraft, location: string, action: Operation, target?: WorkflowTarget) {
  if (draft.error) return
  const url = route(location)
  if (!url) { draft.error = 'Unsupported workflow URL'; return }
  if (draft.steps.length >= 256) { draft.error = 'Workflow exceeds 256 steps'; return }
  const { locator, field } = target ?? {}
  const type = action.op === 'click' && field?.type === 'checkbox' ? 'check' : action.op
  if (!locator && !['navigate', 'scroll', 'wait', 'press'].includes(type)) {
    draft.error = 'No stable element for ' + type
    return
  }
  const step: WorkflowStep = { id: 's' + (draft.steps.length + 1), url, type, locator }
  if (type === 'press') step.key = action.key
  if (type === 'scroll') step.dy = action.dy
  if (type === 'wait') step.ms = action.ms
  if (['fill', 'select', 'check', 'file'].includes(type)) {
    if (!field || (field.options?.length ?? 0) > 500) { draft.error = 'Unsupported form control'; return }
    // 连续更正同一控件只保留一次。跨步骤的重复输入（例如连续两次检索）独立参数化。
    const last = draft.steps.at(-1)
    if (last?.field && last.url === url && last.type === type && JSON.stringify(last.locator) === JSON.stringify(locator)) return
    step.field = 'f' + (draft.fields.length + 1)
    const count = draft.fields.filter(f => f.label === field.label || f.label.startsWith(field.label + ' (')).length
    const label = count ? field.label + ' (' + (count + 1) + ')' : field.label
    draft.fields.push({ ...field, label, key: step.field })
  }
  draft.steps.push(step)
}

export function resultRules(rules: WorkflowCompletion, source: string) {
  if (!rules.successUrl && !rules.success?.some(s => s.trim())) throw Error('请设置提交成功条件')
  if (!rules.successUrl) return rules
  const successUrl = route(rules.successUrl)
  if (!successUrl || new URL(successUrl).origin !== new URL(source).origin || successUrl === source) {
    throw Error('结果页必须是同一站点的其他页面')
  }
  return { ...rules, successUrl }
}

export async function saveWorkflow(draft: WorkflowDraft, title: string, completion?: WorkflowCompletion) {
  if (draft.error) throw new Error(draft.error)
  if (!draft.steps.length) throw new Error('No successful browser_page actions to save')
  if (completion) {
    const submit = draft.steps.findLast(s => s.type === 'click' || (s.type === 'press' && s.key === 'Enter'))
    if (!submit) throw Error('No click or Enter step to confirm')
    completion = resultRules(completion, submit.url)
  }
  const result = JSON.stringify(completion)
  const size = draft.steps.length
  const old = draft.saved
  if (old?.size === size && old.title === title && old.result === result) return { id: old.id, created: false }
  const id = randomUUID()
  const now = Date.now()
  const preset = {
    version: 2, type: 'sessionbox-action-preset', kind: 'web-workflow', id, name: title,
    createdAt: now, updatedAt: now, initialUrl: draft.steps[0].url, partition: 'default',
    stepCount: size, fields: draft.fields, steps: draft.steps, completion
  }
  const raw = JSON.stringify(preset, null, 2)
  if (raw.length > 1024 * 1024) throw new Error('Workflow too large')
  const dir = join(app.getPath('userData'), 'action-presets')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, id + '.json'), raw, { flag: 'wx', mode: 0o600 })
  draft.saved = { id, title, size, result }
  return { id, created: true, steps: size, fields: draft.fields.map(f => f.label) }
}
