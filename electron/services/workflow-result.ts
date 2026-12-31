import { setTimeout as delay } from 'node:timers/promises'
import type { WorkflowCompletion, WorkflowPreset } from '../../shared/workflow'
import { resultRules, route } from './mcp/workflow-draft'

interface Monitor {
  check: () => void
  progress: (message: string) => void
}

const publishing: WorkflowCompletion = {
  success: ['发布成功', '投稿成功', '已提交审核', 'Published successfully'],
  failure: ['发布失败', '上传失败', '投稿失败', 'Upload failed', 'Publish failed'],
  pending: ['上传中', '发布中', '请勿关闭页面', 'Uploading', 'Publishing']
}

// 只有明确的发布动作或预设指定了结果条件才等待，普通点击和检索沿用原流程。
export function completionFor(preset: WorkflowPreset, index: number) {
  const step = preset.steps[index]
  if (!step) return
  const label = step.locator?.text || step.locator?.aria || step.label || ''
  const rules = preset.completion ?? (/^(?:(?:立即|定时|确认|自动)?发布|投稿|publish(?: now)?)$/i.test(label.trim()) ? publishing : undefined)
  return rules && resultRules(rules, step.url)
}

interface Status { success: boolean; failure: boolean; pending: boolean; uploading: boolean }

// 在页面内匹配，只返回状态，避免把页面正文、标题及账号信息带回主进程。
async function status(wc: Electron.WebContents, rules: WorkflowCompletion): Promise<Status> {
  return wc.executeJavaScriptInIsolatedWorld(1027, [{ code: `
    (() => {
      const rules = ${JSON.stringify(rules)}
      const lines = (document.body?.innerText || '').split(/\\n+/).map(s => s.trim()).filter(Boolean)
      const has = (line, words) => !!words?.some(word => word && line.includes(word))
      const pending = line => has(line, rules.pending)
      const uploading = lines.some(line => /^(?:视频|作品|文件)?(?:上传中|正在上传|上传进度|uploading)[… .:：]*(?:\\d+(?:\\.\\d+)?\\s*%)?$/i.test(line) && !/100\\s*%$/.test(line))
      return {
        uploading,
        pending: uploading || lines.some(pending),
        success: lines.some(line => !pending(line) && has(line, rules.success)),
        failure: lines.some(line => has(line, rules.failure))
      }
    })()
  ` }])
}

function deadline(rules: WorkflowCompletion) {
  return Date.now() + Math.min(600_000, Math.max(1, rules.timeoutMs ?? 600_000))
}

// 静态的「点击后请勿关闭」不是上传进度。仅在明确上传中时延后点击。
export async function beforeSubmit(wc: Electron.WebContents, rules: WorkflowCompletion, { check, progress }: Monitor) {
  const until = deadline(rules)
  let waiting = false
  for (;;) {
    check()
    const state = await status(wc, rules)
    check()
    if (state.failure) throw Error('网页提示上传或提交失败，尚未点击提交')
    if (!state.uploading) return state.success
    if (!waiting) progress('文件仍在上传，完成后再提交，请勿关闭页面')
    waiting = true
    if (Date.now() >= until) throw Error('上传等待超时，尚未点击提交')
    await delay(500)
  }
}

export async function waitForResult(wc: Electron.WebContents, source: string, rules: WorkflowCompletion,
  alreadySuccessful: boolean, { check, progress }: Monitor) {
  const until = deadline(rules)
  const target = rules.successUrl && route(rules.successUrl)
  let last = ''
  do {
    check()
    if (wc.isDestroyed()) throw Error('页面已关闭，未确认提交结果，请勿重复提交')
    const url = route(wc.getURL())
    let pending = false
    if (!wc.isLoadingMainFrame()) {
      if (target && url === target) return '已进入指定结果页，请核对提交状态'
      if (url === source) {
        let state: Status | undefined
        try {
          state = await status(wc, rules)
        } catch (error) {
          check()
          if (!wc.isLoadingMainFrame() && route(wc.getURL()) === source) throw error
        }
        check()
        if (state?.failure) throw Error('网页提示上传或提交失败，请核对结果，勿重复提交')
        if (state?.success && !alreadySuccessful) return '网页已确认提交成功'
        pending = !!state?.pending
      }
    }
    const message = pending ? '仍在上传或发布，正在等待网站确认，请勿关闭页面' : '已提交操作，正在等待网站确认，请勿关闭页面'
    if (last !== message) progress(message)
    last = message
    await delay(Math.min(400, Math.max(1, until - Date.now())))
  } while (Date.now() < until)
  check()
  throw Error('等待超时，未确认提交结果。请勿关闭页面或重复提交，可继续等待')
}
