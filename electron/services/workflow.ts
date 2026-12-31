import { setTimeout as delay } from 'node:timers/promises'
import type { WorkflowField, WorkflowPreset } from '../../shared/workflow'
import { resolveTarget, runAction, TargetNotReady } from './mcp/page-actions'
import { route } from './mcp/workflow-draft'
import { beforeSubmit, completionFor, waitForResult } from './workflow-result'

type Values = Record<string, string | boolean>
function enabled({ when }: { when?: { field: string; equals: string | boolean } }, values: Values) {
  return !when || values[when.field] === when.equals
}

export type WorkflowCheckpoint =
  | { index: number; phase: 'step'; inputs: number[]; documentId: number }
  | { index: number; phase: 'result'; alreadySuccessful: boolean }

interface Options {
  check: () => void
  progress: (message: string) => void
  scale: number
  resume?: WorkflowCheckpoint
  checkpoint?: (point: WorkflowCheckpoint) => void
}

function validate(preset: WorkflowPreset, values: Values) {
  if (preset.kind !== 'web-workflow' || !route(preset.initialUrl) || !preset.steps.length ||
      preset.steps.length > 256) throw Error('流程内容无效')
  const fields = new Map(preset.fields.map(f => [f.key, f]))
  for (const field of fields.values()) {
    const v = Object.hasOwn(values, field.key) ? values[field.key] : undefined
    const empty = v == null || v === '' || v === false
    if (field.required && empty) throw Error('请填写「' + field.label + '」')
    if (v != null && typeof v !== (field.type === 'checkbox' ? 'boolean' : 'string')) throw Error('字段类型不匹配')
    if (field.type === 'select' && !empty && !field.options?.some(o => o.value === v)) throw Error('选项已失效')
  }
  for (const step of preset.steps) {
    if (step.when && !fields.has(step.when.field)) throw Error('流程条件字段不存在')
    if (!route(step.url) || route(step.url) !== step.url) throw Error('流程包含无效地址')
    if (!['navigate','move','click','fill','file','check','select','wait','press','scroll'].includes(step.type)) throw Error('不支持的流程步骤')
    if (['fill','file','check','select'].includes(step.type)) {
      const field = fields.get(step.field || '')
      const expected = step.type === 'check' ? 'checkbox' : step.type
      if (!field || (step.type === 'fill' ? ['file','select','checkbox'].includes(field.type) : field.type !== expected)) {
        throw Error('步骤与表单字段不匹配')
      }
      if (step.when && enabled(step, values) && !step.optional && !values[field.key] && field.type !== 'checkbox') {
        throw Error('请填写「' + field.label + '」')
      }
    }
    if (!step.locator && !['navigate','press','scroll','wait'].includes(step.type)) throw Error('步骤缺少元素定位')
  }
  return fields
}

class ConditionMismatch extends Error {
  constructor(message: string, readonly failedRules: number[]) {
    super(message)
  }
}

async function verifyPage(wc: Electron.WebContents, checks: WorkflowPreset['checks'], values: Values) {
  const rules = checks?.map((rule, index) => ({ ...rule, index })).filter(rule => enabled(rule, values))
  if (!rules?.length) return
  // 页面只返回失败的规则编号，不回传正文、账号或表单内容。
  const failed: number[] = await wc.executeJavaScriptInIsolatedWorld(1027, [{ code: `
    (() => {
      const rules = ${JSON.stringify(rules)}
      const compact = s => (s || '').normalize('NFKC').replace(/[\\s\\u200b-\\u200d\\ufeff]/g, '')
      const visible = el => !el.closest('[hidden],[inert],[aria-hidden=true]') &&
        el.checkVisibility({ opacityProperty:true, visibilityProperty:true })
      const labels = new Set()
      const selected = 'input:checked,[role=radio][aria-checked=true],[role=checkbox][aria-checked=true],[role=switch][aria-checked=true]'
      for (const el of document.querySelectorAll(selected)) {
        if (el.localName === 'input' && !el.checked) continue
        // 原生框可能由样式隐藏，关联标签仍可见。只接受已选控件的名称，不做子串匹配。
        const names = Array.from(el.labels || []).filter(visible)
        if (!names.length && !visible(el)) continue
        labels.add(compact(el.getAttribute('aria-label')))
        const ids = (el.getAttribute('aria-labelledby') || '').split(/\\s+/)
        labels.add(compact(ids.map(id => id && document.getElementById(id)?.textContent).join(' ')))
        for (const label of names.length ? names : [el]) {
          labels.add(compact(label.innerText))
          // 同一标签下的次要说明不应改变主选项名称。
          for (const node of label.childNodes) {
            const text = compact(node.nodeType === 3 ? node.textContent : node.nodeType === 1 && visible(node) && node.innerText)
            if (text) { labels.add(text); break }
          }
        }
      }
      labels.delete('')
      const body = rules.some(rule => rule.contains) ? compact(document.body.innerText) : ''
      return rules.filter(rule => rule.checked
        ? !labels.has(compact(rule.checked)) : !rule.contains.some(text => compact(text) && body.includes(compact(text)))
      ).map(rule => rule.index)
    })()
  ` }])
  if (!failed.length) return
  const reasons = failed.map(index => {
    const rule = checks![index]
    return 'checked' in rule ? '未确认选中「' + rule.checked + '」' : '未找到「' + rule.contains.join('」或「') + '」'
  })
  throw new ConditionMismatch('提交条件未通过，' + reasons.join('，') + '。请核对网页后继续', failed.map(index => index + 1))
}

interface Input {
  index: number
  ref: string
  field: WorkflowField
}

// 在最终点击已悬停、尚未按下时核对当前页面。值只在内存中比较，不进日志和预设。
async function verifyFields(wc: Electron.WebContents, inputs: Input[], values: Values) {
  if (!inputs.length) return
  const refs = JSON.stringify(inputs.map(i => i.ref))
  const actual: unknown[] = await wc.executeJavaScriptInIsolatedWorld(1027, [{ code: `
    ${refs}.map(ref => {
      const el = globalThis.__sessionBoxRefs?.get(ref)?.deref()
      if (!el?.isConnected) return null
      return el.type === 'checkbox' ? el.checked : el.isContentEditable ? el.innerText : el.value
    })
  ` }])
  const clean = (v: unknown) => typeof v === 'string' ? v.replace(/[\u200b\r]/g, '') : v
  for (const [i, { field }] of inputs.entries()) {
    if (clean(actual[i]) !== clean(values[field.key] ?? '')) throw Error('「' + field.label + '」已变化，已停止提交')
  }
}

export async function runWorkflow(wc: Electron.WebContents, preset: WorkflowPreset, values: Values,
  preview: boolean, options: Options): Promise<string> {
  let index = -1
  let point: WorkflowCheckpoint | undefined
  let context = '流程准备'
  try {
    return await replay(wc, preset, values, preview, options, (i, name) => {
      index = i
      context = `第 ${i + 1}/${preset.steps.length} 步「${name}」`
      options.progress(context)
    }, next => { point = next })
  } catch (error) {
    options.check()
    if (options.checkpoint && point && !wc.isDestroyed()) {
      if (point.phase === 'result') options.checkpoint(point)
      else if (route(wc.getURL()) === preset.steps[point.index].url) {
        const documentId = await pageIdentity(wc).catch(() => 0)
        options.check()
        if (documentId) options.checkpoint({ ...point, documentId })
      }
    }
    const message = error instanceof Error ? error.message : ''
    let reason = message
    if (error instanceof TargetNotReady) {
      if (message.startsWith('Target moved')) reason = '控件位置仍在变化，请等待页面稳定'
      else if (message.startsWith('Stale ref')) reason = '控件已被页面替换'
      else if (message.startsWith('Target disabled')) reason = '控件暂不可用'
      else reason = '控件被遮挡或超出可见区域，请检查弹窗或加宽页面'
    } else if (!message || message.startsWith('Script failed to execute')) {
      reason = '页面脚本执行失败，请检查页面是否已变化'
    }
    // 主进程日志记录故障位置，不写入表单值、控件文案、页面地址或文件路径。
    console.warn('[workflow] stopped', {
      step: index + 1, total: preset.steps.length, action: preset.steps[index]?.type, phase: point?.phase,
      cause: error instanceof TargetNotReady ? message : error instanceof ConditionMismatch ? 'condition mismatch' : 'workflow error',
      failedRules: error instanceof ConditionMismatch ? error.failedRules : undefined
    })
    throw Error(context + '：' + reason, { cause: error })
  }
}

function pageIdentity(wc: Electron.WebContents): Promise<number> {
  return wc.executeJavaScriptInIsolatedWorld(1027, [{ code: 'performance.timeOrigin' }])
}

async function replay(wc: Electron.WebContents, preset: WorkflowPreset, values: Values,
  preview: boolean, options: Options, progress: (index: number, name: string) => void,
  checkpoint: (point?: WorkflowCheckpoint) => void): Promise<string> {
  const { check, scale, resume } = options
  const fields = validate(preset, values)
  values = { ...values }
  for (const field of fields.values()) {
    const value = values[field.key]
    if (field.type === 'datetime-local' && field.dateTimeSeparator && typeof value === 'string') {
      values[field.key] = value.replace('T', field.dateTimeSeparator)
    }
  }
  const current = () => {
    check()
    if (wc.isDestroyed()) throw Error('目标标签已关闭')
    return route(wc.getURL())
  }
  const initial = route(preset.initialUrl)
  if (!resume && URL.parse(current())?.origin !== new URL(initial).origin) throw Error('请选择流程的起始站点')
  const stop = preset.steps.findLastIndex(s => s.type === 'click' || (s.type === 'press' && s.key === 'Enter'))
  const completion = !preview && completionFor(preset, stop)
  const inputs = new Map<string, Input>()
  let lastRoute = initial
  if (resume?.phase === 'step') {
    lastRoute = preset.steps[resume.index].url
    if (current() !== lastRoute || await pageIdentity(wc) !== resume.documentId) {
      throw Error('原页面已刷新或跳转，断点已失效，请核对网页')
    }
    // 退出控制时临时引用被清空。保留步骤序号，在提交前重新定位、核对原有的输入。
    for (const i of resume.inputs) {
      const step = preset.steps[i]
      inputs.set(JSON.stringify(step.locator), { index: i, ref: '', field: fields.get(step.field!)! })
    }
  } else if (!resume && preset.steps[0].type !== 'navigate' && current() !== initial) await wc.loadURL(initial)

  let outcome = ''
  for (const [index, step] of preset.steps.entries()) {
    check()
    if (index < (resume?.index ?? 0)) continue
    if (!enabled(step, values)) continue
    const number = index + 1
    const field = fields.get(step.field || '')
    const name = step.label || field?.label || step.locator?.text || step.key || step.type
    progress(index, name)
    if (resume?.phase === 'result' && index === resume.index) {
      if (!completion || index !== stop) throw Error('结果断点无效，请核对网页')
      checkpoint(resume)
      return await waitForResult(wc, step.url, completion, resume.alreadySuccessful, options)
    }
    if (step.type === 'navigate') {
      inputs.clear()
      await wc.loadURL(step.url)
      continue
    }
    const guard = () => {
      if (current() !== step.url) throw Error('页面地址发生变化，已停止操作')
    }
    if (step.url !== lastRoute) inputs.clear()
    lastRoute = step.url
    checkpoint({ index, phase: 'step', inputs: [...inputs.values()].map(i => i.index), documentId: 0 })
    let alreadySuccessful = false
    if (index === stop && completion && current() === step.url && !wc.isLoadingMainFrame()) {
      alreadySuccessful = await beforeSubmit(wc, completion, { check: guard, progress: options.progress })
    }
    // 只轮询地址与控件。上传、点击和键盘输入一律只分发一次。
    const until = Date.now() + (step.optional ? 1200 : 30_000)
    let ref: string | null = null
    do {
      if (current() === step.url && !wc.isLoadingMainFrame()) {
        if (!step.locator) break
        ref = await resolveTarget(wc, step.locator, guard)
        if (ref) break
      }
      await delay(200)
    } while (Date.now() < until)
    if (step.optional && !ref) continue
    if (current() !== step.url || (step.locator && !ref) || wc.isLoadingMainFrame()) {
      throw Error('未找到可用的页面或控件，请检查登录状态和页面布局')
    }
    if (index === stop && preview) return `已停在第 ${number} 步「${name}」之前，请在页面核对并手动继续`
    const value = field && values[field.key]
    if (step.type === 'file' && !value && !field?.required) continue
    const verify = async () => {
      guard()
      await verifyPage(wc, preset.checks, values)
      guard()
      for (const input of inputs.values()) {
        if (input.ref) continue
        const found = await resolveTarget(wc, preset.steps[input.index].locator!, guard, false)
        if (!found) throw Error('「' + input.field.label + '」已变化，无法核对')
        input.ref = found
      }
      await verifyFields(wc, [...inputs.values()], values)
      guard()
    }
    // 鼠标按下、按键或选择文件后，不再发放会重复该操作的断点。
    const dispatch = () => checkpoint(index === stop && completion
      ? { index, phase: 'result', alreadySuccessful } : undefined)
    if (index === stop && step.type === 'press') await verify()
    guard()
    const action = {
      op: step.type, ref: ref ?? undefined, key: step.key, dy: step.dy, ms: step.ms,
      label: name.slice(0, 60), text: field ? String(value ?? '') : undefined
    }
    // 只在鼠标尚未按下时重新定位，避免重发点击、文件上传、输入及提交。
    const readyUntil = Math.min(until, Date.now() + 4000)
    for (;;) {
      try {
        await runAction(wc, action, guard, scale, undefined, index === stop && step.type === 'click' ? verify : 'native',
          undefined, dispatch)
        break
      } catch (error) {
        if (!(error instanceof TargetNotReady) || step.type !== 'click' || !step.locator) throw error
        do {
          if (Date.now() >= readyUntil) throw error
          await delay(150)
          guard()
          ref = await resolveTarget(wc, step.locator, guard)
        } while (!ref)
        action.ref = ref
      }
    }
    check()
    if (field && ref && field.type !== 'file') inputs.set(JSON.stringify(step.locator), { index, ref, field })
    if (index === stop && completion) outcome = await waitForResult(wc, step.url, completion, alreadySuccessful, options)
    else if (['click','press','check','select','file'].includes(step.type)) await delay(200)
    checkpoint()
  }
  check()
  return outcome || '流程步骤已执行完毕，请在网页核对结果'
}
