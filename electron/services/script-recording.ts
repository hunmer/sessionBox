import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentSpaces } from './mcp/spaces'
import type { ToolContext } from './mcp/types'
import { getActionPresetDir } from './recording-links'

export interface ScriptDraft {
  origin: string
  code: string
  verify?: string
  keys: string[]
  saved?: { id: string; title: string }
}

export function pageOrigin(url: string) {
  const parsed = URL.parse(url)
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) throw Error('请选择 HTTP(S) 网页')
  return parsed.origin
}

export async function saveScript(draft: ScriptDraft, title: string, check: () => void) {
  if (draft.saved?.title === title) return { id: draft.saved.id, created: false }
  const { origin, code, verify, keys } = draft
  const id = randomUUID()
  const now = Date.now()
  const preset = {
    version: 2, type: 'sessionbox-action-preset', kind: 'web-script', id, name: title,
    createdAt: now, updatedAt: now, initialUrl: origin, partition: 'default', stepCount: 1,
    steps: [{ id: 's1', type: 'script', payload: { code, verify, keys } }]
  }
  const dir = getActionPresetDir()
  await mkdir(dir, { recursive: true })
  check()
  await writeFile(join(dir, id + '.json'), JSON.stringify(preset, null, 2), { flag: 'wx', mode: 0o600 })
  draft.saved = { id, title }
  return { id, created: true, keys }
}

export async function loadScript(id: string, origin: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw Error('无效的脚本 ID')
  const preset = JSON.parse(await readFile(join(getActionPresetDir(), id + '.json'), 'utf8')
    .catch(() => { throw Error('脚本不存在') }))
  const step = preset.steps?.[0]
  const payload = step?.payload
  if (preset.kind !== 'web-script' || preset.id !== id || step?.type !== 'script' ||
      typeof payload?.code !== 'string' || !Array.isArray(payload.keys) ||
      !payload.keys.every((k: unknown) => typeof k === 'string') ||
      (payload.verify !== undefined && typeof payload.verify !== 'string')) throw Error('脚本录制无效')
  if (preset.enabled === false) throw Error('录制已禁用')
  if (preset.initialUrl !== origin) throw Error('请选择与脚本同源的页面')
  const { code, verify, keys } = payload as ScriptDraft
  return { id, name: String(preset.name), origin, code, verify, keys }
}

export async function listScripts(origin: string) {
  const items = []
  const files = await readdir(getActionPresetDir()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const script = await loadScript(file.slice(0, -5), origin).catch(() => null)
    if (script) items.push({ id: script.id, name: script.name, keys: script.keys })
  }
  return { items }
}

// 只向目标网页派发一次。参数作为 JSON 数据传递，绝不对 JS 源码执行 {{...}} 替换。
export async function executeScript(wc: Electron.WebContents, script: ScriptDraft, params: Record<string, unknown>) {
  const { code, verify, keys, origin } = script
  if (pageOrigin(wc.getURL()) !== origin) throw Error('目标页面已变更')
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('参数须为 JSON 对象')
  const missing = keys.filter(k => !Object.hasOwn(params, k))
  if (missing.length) throw Error('缺少参数 ' + missing.join(', '))
  const json = JSON.stringify(params)
  if (json.length > 65536) throw Error('参数过长')
  const raw = await wc.executeJavaScript(`(async () => {
    if (location.origin !== ${JSON.stringify(origin)}) throw Error("页面已变更")
    const params = JSON.parse(${JSON.stringify(json)})
    const result = await (async (params) => {
      ${code}
    })(params)
    const verified = ${verify ? `(await (\n${verify}\n)) === true` : 'true'}
    const output = JSON.stringify({result, verified})
    if (output.length > 65536) throw Error("返回值过长，请缩小结果范围")
    return output
  })()`)
  if (typeof raw !== 'string' || raw.length > 65536) throw Error('无效的脚本结果')
  const result = JSON.parse(raw)
  const verified = verify ? result.verified === true : null
  return { success: verified !== false, result: result.result ?? null, verified, checked: !!verify }
}

// 管理中心和内置 Agent 都按 ID 重读本地录制，不接受调用者传入替换后的脚本。
export async function playScriptRecording(ctx: Omit<ToolContext, 'sessionId'>, tabId: string,
  id: string, params: Record<string, unknown>) {
  const { webviewManager } = ctx
  const sessionId = randomUUID()
  try {
    const wc = webviewManager.getWebContents(tabId)
    if (!wc) throw Error('目标页面已关闭')
    const script = await loadScript(id, pageOrigin(wc.getURL()))
    if (wc !== webviewManager.getWebContents(tabId)) throw Error('目标页面已变更')
    const task = agentSpaces.attach({ ...ctx, sessionId }, tabId, true, () => {})
    const output = await agentSpaces.run(task, () => executeScript(wc, script, params))
    return { ...output, error: output.success ? undefined : '脚本校验未通过' }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message.slice(0, 300) : '脚本执行失败' }
  } finally {
    agentSpaces.disconnect(sessionId)
  }
}
