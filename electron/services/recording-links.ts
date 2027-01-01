import { app, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'

export function getActionPresetDir(): string {
  return join(app.getPath('userData'), 'action-presets')
}

const actionTypes = new Set(['navigate', 'click', 'input', 'change', 'scroll', 'keydown', 'hover', 'file'])
const workflowTypes = new Set(['navigate', 'move', 'click', 'fill', 'select', 'check', 'file', 'press', 'scroll', 'wait'])

function isWebUrl(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  return ['http:', 'https:'].includes(new URL(value).protocol)
}

// 分享和导入只传递录制内容，ID、文件路径及会话分区由本机管理。
export function portablePreset(value: any) {
  const workflow = value?.kind === 'web-workflow'
  const types = workflow ? workflowTypes : actionTypes
  if (typeof value?.name !== 'string' || !value.name.trim() ||
      (value.kind != null && !workflow) ||
      (value.initialUrl && !isWebUrl(value.initialUrl)) ||
      !Array.isArray(value.steps) || !value.steps.length ||
      !value.steps.every((step: any) => types.has(step?.type) &&
        (step.type !== 'navigate' || isWebUrl(step.payload?.url || step.url))) ||
      (workflow && (!Array.isArray(value.fields) || !value.fields.every((field: any) =>
        typeof field?.key === 'string' && typeof field.type === 'string' && typeof field.label === 'string')))) {
    throw new Error('录制内容无效')
  }
  return {
    name: value.name.trim(), initialUrl: value.initialUrl || '', enabled: value.enabled !== false,
    steps: value.steps.map((step: any) => {
      if (step.type === 'file' && Array.isArray(step.payload?.files)) {
        step.payload.files = step.payload.files.map((file: string) => file.split(/[\\/]/).pop())
      }
      if (typeof step.id !== 'string' || !step.id) step.id = randomUUID()
      return step
    }),
    ...(workflow ? { kind: value.kind, fields: value.fields, checks: value.checks, completion: value.completion } : {})
  }
}

export function parseRecordingLink(url: string) {
  const link = URL.parse(url)
  if (!link) return
  if (link.protocol !== 'sessionbox:' || link.host !== 'json' || (link.pathname && link.pathname !== '/')) return
  try {
    const payload = JSON.parse(link.searchParams.get('data') || '')
    if (payload?.action === 'importRecording') return payload
  } catch {
    return
  }
}

async function saveImportedPreset(preset: ReturnType<typeof portablePreset>) {
  const id = randomUUID()
  const now = Date.now()
  const item = {
    ...preset, id, type: 'sessionbox-action-preset', version: preset.kind ? 2 : 1,
    createdAt: now, updatedAt: now, partition: 'default', stepCount: preset.steps.length
  }
  try {
    const dir = getActionPresetDir()
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, id + '.json'), JSON.stringify(item, null, 2), { flag: 'wx', mode: 0o600 })
    return { success: true, name: item.name }
  } catch {
    return { success: false, error: '写入录制文件失败' }
  }
}

const pending = new Map<string, { win: BrowserWindow; key: string; answer: (accepted: boolean) => void }>()

export function resolveRecordingImport(win: BrowserWindow, id: string, accepted: boolean) {
  const request = pending.get(id)
  if (request?.win === win) request.answer(accepted === true)
}

function previewText(value: unknown) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 160) : ''
}

function previewStep(step: any) {
  const url = step.type === 'navigate' ? step.payload?.url || step.url : step.url
  const site = isWebUrl(url) ? new URL(url).hostname : ''
  const target = previewText(step.label) || previewText(step.locator?.name) ||
    (['click', 'hover', 'move'].includes(step.type) ? previewText(step.locator?.text) : '') ||
    previewText(step.locator?.id) || previewText(step.locator?.tag)
  return { type: step.type, site, target }
}

export async function confirmRecordingImport(win: BrowserWindow, payload: { preset?: unknown }) {
  const id = randomUUID()
  const wc = win.webContents
  const cancel = () => resolveRecordingImport(win, id, false)
  try {
    const key = JSON.stringify(payload.preset ?? null)
    if ([...pending.values()].some(item => item.win === win && item.key === key)) {
      return { success: false, cancelled: true }
    }
    const preset = portablePreset(payload.preset)
    const site = preset.initialUrl ? new URL(preset.initialUrl).hostname : '未指定网站'
    const accepted = await new Promise<boolean>(answer => {
      pending.set(id, { win, key, answer })
      wc.once('destroyed', cancel)
      wc.once('did-navigate', cancel)
      wc.send('on:recording:preview', { id, name: previewText(preset.name), site, steps: preset.steps.map(previewStep) })
    })
    if (!accepted || win.isDestroyed()) return { success: false, cancelled: true }
    const result = await saveImportedPreset(preset)
    if (!win.isDestroyed()) {
      if (result.success) wc.send('on:recording:imported', preset.name)
      else wc.send('on:recording:import-error', '写入录制文件失败')
    }
    return result
  } catch {
    if (!win.isDestroyed()) wc.send('on:recording:import-error', '录制链接无效或内容不完整')
    return { success: false }
  } finally {
    pending.delete(id)
    wc.off('destroyed', cancel)
    wc.off('did-navigate', cancel)
  }
}
