import { setTimeout as delay } from 'node:timers/promises'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { CursorOptions } from '../../../shared/mcp'
import type { WorkflowLocator, WorkflowTarget } from '../../../shared/workflow'

export const actionSchema = z.object({
  op: z.enum(['move', 'click', 'fill', 'press', 'scroll', 'wait', 'file', 'select', 'check']),
  ref: z.string().max(24).optional(),
  x: z.number().nonnegative().optional(),
  y: z.number().nonnegative().optional(),
  text: z.string().max(16000).optional(),
  key: z.string().max(24).optional(),
  dy: z.number().min(-10000).max(10000).optional(),
  ms: z.number().int().min(1).max(3000).optional(),
  label: z.string().max(60).optional()
}).refine(a => {
  if ((a.x == null) !== (a.y == null) || (a.ref != null && a.x != null)) return false
  const target = !!a.ref || a.x != null
  switch (a.op) {
    case 'press': return !!a.key
    case 'scroll': return !!a.dy
    case 'wait': return !!a.ms
    case 'file': return !!a.ref && !!a.text
    case 'check': return target && (a.text === 'true' || a.text === 'false')
    case 'select':
    case 'fill': return target && a.text != null
    default: return target
  }
}, 'Use ref OR x,y. file needs ref. Supply fill/file/select/check.text, press.key, scroll.dy or wait.ms.')

type Action = z.infer<typeof actionSchema>
type Point = { x: number; y: number }

// 仅在未派发输入时返回此错误。隔离世界直接抛错会被 Electron 替换成通用脚本异常。
export class TargetNotReady extends Error {}

// 保持页面引用和鼠标状态在独立 JS 世界中。外部参数只通过 JSON 传入。
async function inPage<T>(wc: Electron.WebContents, body: string, arg: unknown = null): Promise<T> {
  const code = `(arg => { ${body}\n})(${JSON.stringify(arg)})`
  const result = await wc.executeJavaScriptInIsolatedWorld(1027, [{ code }])
  if (result?.__targetBlocked) throw new TargetNotReady(result.__targetBlocked)
  return result
}

let snapshotId = 0
export function snapshot(wc: Electron.WebContents, limit = 2400): Promise<string> {
  return inPage(wc, String.raw`
    const refs = globalThis.__sessionBoxRefs = new Map()
    const selector = 'a[href],button,input,select,textarea,summary,[contenteditable=true],[tabindex]:not([tabindex="-1"]),[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[role=textbox]'
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    const compact = s => (s || '').slice(0, 1024).replace(/\s+/g, ' ').trim().slice(0, 120)
    let out = '', visited = 0, node
    while ((node = walker.nextNode()) && ++visited <= 10000) {
      const text = node.nodeType === 3
      const el = text ? node.parentElement : node
      if (text ? (el.closest(selector + ',script,style,noscript') || !compact(node.textContent)) : !el.matches(selector)) continue
      const r = el.getBoundingClientRect()
      const file = !text && el.localName === 'input' && el.type === 'file'
      if (!file && (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth ||
          !r.width || !r.height || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue
      let line
      if (text) {
        line = compact(node.textContent)
      } else {
        const ref = '@' + arg.id + '.' + refs.size.toString(36)
        refs.set(ref, new WeakRef(el))
        const role = el.getAttribute('role') || (el.localName === 'input' ? el.type : el.localName)
        const name = compact(el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.placeholder ||
          el.title || (el.isContentEditable || /^(input|textarea|select)$/.test(el.localName) ? '' : el.textContent))
        line = ref + ' ' + compact(role) + (name ? ' ' + name : '') + (el.disabled ? ' disabled' : '')
        if (file && el.accept) line += ' ' + compact(el.accept)
        if (el.localName === 'select') line += ' ' + Array.from(el.options).slice(0,30).map(o =>
          compact(o.value) + (o.label !== o.value ? '=' + compact(o.label) : '')).join('|')
      }
      out += (out ? '\n' : '') + line
      if (out.length >= arg.limit) return out.slice(0, arg.limit - 1) + '…'
    }
    return out
  `, { limit: Math.min(12000, Math.max(1, Math.floor(limit))), id: (++snapshotId).toString(36) })
}

type Destination = Point & {
  from: Point
  width: number
  height: number
  targetWidth: number
  visible: boolean
  pointer: boolean
  dpr: number
  target?: WorkflowTarget
  nativeDate: boolean
}

// 曲线的两个控制点位于连线同侧。距离越长、目标越窄，预留的移动时间越多。
function movement(to: Destination, cursor?: CursorOptions) {
  const { from, x, y, width, height, targetWidth } = to
  const dx = x - from.x, dy = y - from.y
  const distance = Math.hypot(dx, dy)
  if (!(cursor?.humanize ?? to.visible) || distance < 3) return { path: [{ x, y }], duration: 0 }
  const difficulty = Math.log2(1 + distance / Math.max(8, Math.min(targetWidth, 90)))
  const duration = Math.round(Math.min(550, 115 + 65 * difficulty) / (cursor?.cursorSpeed ?? 1))
  const samples = Math.ceil(duration / 16)
  const bend = Math.min(88, distance * .16) * (Math.random() < .5 ? -1 : 1)
  const nx = -dy / distance * bend, ny = dx / distance * bend
  const path: Point[] = [from]
  for (let i = 1; i < samples; i++) {
    const p = i / samples
    const t = p * p * (3 - 2 * p)
    const u = 1 - t
    const a = 3 * u * u * t, b = 3 * u * t * t
    const along = .3 * a + .72 * b + t * t * t
    const across = a + .58 * b
    path.push({
      x: Math.max(0, Math.min(width - 1, from.x + along * dx + across * nx)),
      y: Math.max(0, Math.min(height - 1, from.y + along * dy + across * ny))
    })
  }
  path.push({ x, y })
  return { path, duration }
}

export function clearPointer(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return
  void inPage(wc, 'globalThis.__sessionBoxCursor?.dispose(); delete globalThis.__sessionBoxPoint; delete globalThis.__sessionBoxRefs').catch(() => {})
}

// 控件信息在执行动作时提取，不持久化快照引用、坐标或用户输入。
const targetHelpers = String.raw`
  const compact = s => (s || '').replace(/\s+/g,' ').trim()
  const safe = s => {
    const v = compact(s)
    return !v || v.length > 120 || /^(?:https?:|file:|[a-z]:\\|\/)|[\w-]{40,}/i.test(v) ? undefined : v
  }
  const path = node => {
    const parts = []
    for (let e=node; e; e=e.parentElement) {
      let n = 1
      for (let p=e.previousElementSibling; p; p=p.previousElementSibling) if (p.localName===e.localName) n++
      parts.unshift(e.localName + ':nth-of-type(' + n + ')')
    }
    return parts.join('>')
  }
  const labelText = e => {
    if (!e || e.isContentEditable || /^(input|select|textarea)$/.test(e.localName) ||
        e.querySelector?.('select,textarea,[contenteditable=true]') ||
        (e.localName !== 'label' && e.querySelector?.('input'))) return
    return safe(e.innerText || e.textContent)
  }
`

const describeTarget = targetHelpers + String.raw`
  function describe(node) {
    const clicking = arg.op === 'click' || arg.op === 'check'
    const owner = clicking && !node.isContentEditable
      ? node.closest?.('input,button,a[href],label,select,textarea,[role=button],[role=link],[role=checkbox],[role=tab]') || node
      : node
    const e = owner.localName === 'label' && owner.control?.type === 'checkbox' ? owner.control : owner
    const tag = e.localName
    const inputType = tag === 'input' ? e.type : undefined
    const locator = {tag, inputType, css:path(e), id:safe(e.id), name:safe(e.name),
      testId:safe(e.getAttribute('data-testid')), aria:safe(e.getAttribute('aria-label')), placeholder:safe(e.placeholder)}
    if (clicking && (e.childElementCount === 0 || /^(button|a|label|summary)$/.test(tag) || e.getAttribute('role'))) {
      locator.text = labelText(e)
    }
    const box = inputType === 'checkbox' && !e.closest?.('[role=radio],[role=radiogroup],[class*="radio" i]')
    if (!['fill','select','file','check'].includes(arg.op) && !(clicking && box)) return {locator}
    const type = (tag === 'textarea' || e.isContentEditable) ? 'textarea' : tag === 'select' ? 'select'
      : /^(file|checkbox|password|email|number|tel|url|date|datetime-local|time)$/.test(inputType) ? inputType : 'text'
    const label = locator.aria || safe(e.labels?.[0]?.innerText) || locator.placeholder || locator.name || locator.id ||
      ({file:'选择文件',checkbox:'勾选项',select:'下拉选项',password:'密码',textarea:'正文'})[type] || '输入内容'
    const field = {label, type, placeholder:locator.placeholder, required:!!e.required || e.getAttribute('aria-required') === 'true' || type === 'file'}
    if (type === 'file') field.accept = e.accept || undefined
    if (type === 'select') field.options = Array.from(e.options).filter(o=>!o.disabled && !o.parentElement?.disabled)
      .map(o=>({value:o.value,label:compact(o.label)}))
    return {locator, field}
  }
`

// 跨行链接逐段命中测试。重定位与真正按下鼠标时使用同一套可见区域判断。
const hitTest = `
  const hitPoint = (el, fullyVisible = false) => {
    const box = el.type === 'checkbox' && el.labels?.[0] || el
    for (const r of box.getClientRects()) {
      const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
      const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
      if (right <= left || bottom <= top) continue
      if (fullyVisible && (left !== r.left || right !== r.right || top !== r.top || bottom !== r.bottom)) continue
      const x = (left + right) / 2, y = (top + bottom) / 2
      const hit = document.elementFromPoint(x, y)
      if (box.contains(hit)) return { x, y, hit }
    }
  }
`

/** 同源和导航由调用方校验。只重新定位匹配的元素，不回退到旧坐标。 */
export async function resolveTarget(wc: Electron.WebContents, locator: WorkflowLocator,
  check: () => void, scroll = true): Promise<string | null> {
  check()
  const ref = await inPage<string | null>(wc, targetHelpers + hitTest + `
    const l = arg.locator
    if (!l.tag && !l.css && !l.text) return null
    const selector = l.tag || l.css || 'button,label,summary,a,div,span,p,li,[role]'
    const candidates = Array.from(document.querySelectorAll(selector)).filter(e => {
      if (l.inputType && e.type !== l.inputType || l.name && e.name !== l.name ||
          l.aria && compact(e.getAttribute('aria-label')) !== l.aria ||
          l.placeholder && compact(e.placeholder) !== l.placeholder ||
          l.text && labelText(e) !== l.text) return false
      if (e.disabled || e.getAttribute('aria-disabled') === 'true') return false
      if (e.type === 'file') return true
      const shown = n => n && n.checkVisibility({opacityProperty:true,visibilityProperty:true})
      return shown(e) || (e.type === 'checkbox' && shown(e.labels?.[0]))
    })
    let matches = candidates
    if (l.testId) matches = matches.filter(e => e.getAttribute('data-testid') === l.testId)
    if (l.id && !l.testId) matches = matches.filter(e => e.id === l.id)
    if (!l.tag && !l.css && l.text) {
      if (matches.length > 1) matches = matches.filter(e=>!matches.some(other=>e!==other && e.contains(other)))
      // 文本常在 pointer-events:none 的子节点中。沿用具有相同文案的真实控件。
      matches = [...new Set(matches.map(e => {
        const control = e.closest?.('button,label,summary,a[href],[role=button],[role=tab]')
        return control && labelText(control) === l.text ? control : e
      }))].filter(e => candidates.includes(e))
    }
    const semantic = l.id || l.testId || l.text || l.name || l.placeholder || l.aria
    if (l.css && l.tag && (!semantic || matches.length > 1 && l.index == null)) {
      matches = matches.filter(e=>e.matches(l.css))
    }
    let el = l.index == null ? (matches.length === 1 && matches[0]) : matches.at(l.index)
    if (!el) return null
    // 弹窗窄于内容时，底栏按钮可能被裁切。仅允许同一弹窗中唯一可点的同名入口替代。
    if (l.text && !l.tag && !l.css && matches.length > 1 && !hitPoint(el, true)) {
      const dialog = 'dialog[open],[role=dialog],[aria-modal=true]'
      const scope = el.closest?.(dialog)
      if (scope) {
        const visible = matches.filter(e => e.closest(dialog) === scope && hitPoint(e, true))
        if (visible.length === 1) el = visible[0]
      }
    }
    if (arg.scroll && el.type !== 'file' && !hitPoint(el, true)) {
      (el.type === 'checkbox' && el.labels?.[0] || el).scrollIntoView({block:'center',behavior:'instant'})
    }
    const refs = globalThis.__sessionBoxRefs ??= new Map()
    refs.set(arg.ref, new WeakRef(el))
    return arg.ref
  `, { locator, scroll, ref: '@w.' + (++snapshotId).toString(36) })
  check()
  return ref
}

async function uploadFile(wc: Electron.WebContents, ref: string, file: string, check: () => void,
  record?: (target: WorkflowTarget) => void, dispatch?: () => void) {
  if (!isAbsolute(file) || !(await stat(file).catch(() => null))?.isFile()) throw Error('Expected a local file')
  check()
  const result = await inPage<{ selector: string; target: WorkflowTarget }>(wc, describeTarget + `
    const el = globalThis.__sessionBoxRefs?.get(arg.ref)?.deref()
    if (!el?.isConnected || el.localName !== 'input' || el.type !== 'file' || el.disabled) throw Error('Expected file input')
    return {selector:path(el),target:describe(el)}
  `, { op: 'file', ref })
  check()
  record?.(result.target)
  const debug = wc.debugger
  const owned = !debug.isAttached()
  if (owned) debug.attach('1.3')
  try {
    check()
    const { root } = await debug.sendCommand('DOM.getDocument', { depth: 0 })
    check()
    const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: result.selector })
    check()
    if (!nodeId || !await inPage<boolean>(wc, `
      const el = globalThis.__sessionBoxRefs?.get(arg.ref)?.deref()
      return el && !el.disabled && el.type === 'file' && el === document.querySelector(arg.selector)
    `, { ref, selector: result.selector })) throw Error('File input changed')
    check()
    dispatch?.()
    await debug.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] })
  } finally {
    if (owned && !wc.isDestroyed() && debug.isAttached()) debug.detach()
  }
}

const locate = hitTest + `
  let x = arg.x ?? innerWidth / 2, y = arg.y ?? innerHeight / 2
  const target = globalThis.__sessionBoxRefs?.get(arg.ref)?.deref()
  let hit
  if (arg.ref) {
    if (!target?.isConnected) return { __targetBlocked: 'Stale ref. Snapshot again.' }
    const point = hitPoint(target)
    if (point) ({x, y, hit} = point)
  } else hit = document.elementFromPoint(x, y)
  if (!hit) return { __targetBlocked: 'Target outside viewport or covered. Snapshot again.' }
  let el = target || hit
  if (arg.op === 'check' && el.type !== 'checkbox') el = el.closest?.('label')?.control || el
  if (arg.op === 'check' && el.type !== 'checkbox') throw Error('Expected checkbox')
  if (arg.op !== 'move' && (el.disabled || el.getAttribute?.('aria-disabled') === 'true')) return { __targetBlocked: 'Target disabled' }
`

const focus = `
  if (arg.op === 'select' || (arg.op === 'fill' && /^(date|datetime-local|time)$/.test(el.type))) {
    if (el.readOnly) throw Error('Not editable')
    if (arg.op === 'select' && (el.localName !== 'select' || el.multiple ||
        !Array.from(el.options).some(o => o.value === arg.text && !o.disabled && !o.parentElement?.disabled))) throw Error('Invalid select option')
    el.focus({ preventScroll: true })
    el.value = arg.text
    if (el.value !== arg.text || el.validity?.badInput || el.validity?.rangeOverflow || el.validity?.rangeUnderflow) throw Error('Invalid value')
    el.dispatchEvent(new Event('input', {bubbles:true}))
    el.dispatchEvent(new Event('change', {bubbles:true}))
    return true
  }
  if (arg.op === 'fill' && (el.readOnly || !(el.isContentEditable || el.localName === 'textarea' ||
    (el.localName === 'input' && /^(text|email|number|password|search|tel|url)$/.test(el.type))))) throw Error('Not editable')
  el.focus({ preventScroll: true })
  if (document.activeElement !== el) throw Error('Focus failed')
  if (arg.op === 'fill') {
    if (el.isContentEditable) getSelection().selectAllChildren(el)
    else el.select()
  }
`

// 隐藏的 guest 不一定处理原生滚轮事件，在命中元素最近的滚动区域移动。
const scroll = `
  let box = el
  while (box && box !== document.scrollingElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) {
      if (arg.dy < 0 ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight) break
    }
    box = box.parentElement
  }
  ;(box || document.scrollingElement)?.scrollBy({ top: arg.dy, behavior: 'instant' })
`

const keyCodes = new Set([
  'Backspace', 'Tab', 'Enter', 'Escape', 'Space', 'PageUp', 'PageDown', 'End', 'Home',
  'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Delete'
])

export async function runAction(wc: Electron.WebContents, action: Action, assertControl: () => void,
  displayScale = 1, cursor?: CursorOptions, clickMode: 'native' | 'prepare' | (() => Promise<void>) = 'native',
  record?: (target: WorkflowTarget) => void, dispatch?: () => void): Promise<void> {
  assertControl()
  const { op, ref, x, y, label, text, key, dy, ms } = actionSchema.parse(action)
  if (op === 'wait') {
    const deadline = Date.now() + ms!
    while (Date.now() < deadline) {
      await delay(Math.min(75, deadline - Date.now()))
      assertControl()
    }
    return
  }
  if (op === 'press' && !keyCodes.has(key!)) throw new Error('Unsupported key')
  if (op === 'file') return uploadFile(wc, ref!, text!, assertControl, record, dispatch)
  const args = { op, ref, x, y, label, dy }
  if (op !== 'press' || ref || x != null) {
    const capture = record && (op !== 'scroll' || ref || x != null)
    const location = await inPage<Destination>(wc, locate + (capture ? describeTarget : '') + `
      const cursor = globalThis.__sessionBoxCursor
      const previous = globalThis.__sessionBoxPoint
      const from = cursor?.position() || (previous ? {x: previous.x, y: previous.y} : {x: innerWidth/2, y: innerHeight/2})
      globalThis.__sessionBoxPoint = {x, y, target: new WeakRef(el)}
      return {x, y, from, target:${capture ? 'describe(el)' : 'undefined'}, width: innerWidth, height: innerHeight, targetWidth: el.getBoundingClientRect().width,
        nativeDate:/^(date|time|datetime-local)$/.test(el.type),
        visible:document.visibilityState === "visible", pointer:!!cursor, dpr:devicePixelRatio}
    `, args)
    assertControl()
    if (location.target) record?.(location.target)
    const { path, duration } = movement(location, cursor)
    if (location.pointer) {
      const actionLabel = label || { move: '移动', click: '点击', fill: '填写', scroll: '滚动', press: '按键', select: '选择', check: '勾选' }[op]
      await inPage(wc, 'globalThis.__sessionBoxCursor?.place(arg.path, arg.duration, arg.label)', { path, duration, label: actionLabel })
      assertControl()
    }
    // 同一组 CSS 坐标一次性交给合成器，原生输入按时间发送，不逐帧执行页面脚本。
    const zoom = location.dpr / displayScale
    const point = { x: Math.round(location.x * zoom), y: Math.round(location.y * zoom) }
    const start = performance.now()
    for (let i = 0; i < path.length; i++) {
      const remaining = duration * i / Math.max(1, path.length - 1) - (performance.now() - start)
      if (remaining > 0) await delay(remaining)
      assertControl()
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(path[i].x * zoom), y: Math.round(path[i].y * zoom) })
      assertControl()
    }
    if (op === 'move') return
    if (op === 'scroll') {
      await inPage(wc, locate + scroll, args)
      return
    }
    // 悬停可能使菜单展开或页面跳转。重新验证目标并拒绝点到其他元素。
    if (location.visible || typeof clickMode === 'function') {
      await delay(100)
      assertControl()
    }
    if (op === 'click' && typeof clickMode === 'function') {
      await clickMode()
      assertControl()
    }
    const validate = `
      const point = globalThis.__sessionBoxPoint
      if (devicePixelRatio !== arg.dpr || point?.target.deref() !== el || point.x !== x || point.y !== y) return { __targetBlocked: 'Target moved. Snapshot again.' }
      if (arg.op === 'check' && el.checked === (arg.text === 'true')) return true
      if (arg.op === 'click' || arg.op === 'check') globalThis.__sessionBoxCursor?.click()
    `
    const clicking = op === 'click' || op === 'check'
    const handled = await inPage(wc, locate + validate + (clicking ? '' : focus), {
      ...args, dpr: location.dpr, text: op === 'select' || op === 'check' || location.nativeDate ? text : undefined
    })
    assertControl()
    if (handled) return
    if (clicking) {
      if (clickMode === 'prepare') return
      const left = { ...point, button: 'left' as const, clickCount: 1 }
      dispatch?.()
      wc.sendInputEvent({ type: 'mouseDown', ...left })
      wc.sendInputEvent({ type: 'mouseUp', ...left })
      if (op === 'check') {
        await delay(50)
        assertControl()
        if (!await inPage(wc, 'return globalThis.__sessionBoxPoint?.target.deref()?.checked === arg', text === 'true')) {
          throw Error('Checkbox change failed')
        }
      }
      return
    }
  }
  if (op === 'fill' && text) return wc.insertText(text)
  const keyCode = op === 'fill' ? 'Backspace' : key!.replace(/^Arrow/, '')
  if (op === 'press') dispatch?.()
  wc.sendInputEvent({ type: 'keyDown', keyCode })
  if (keyCode === 'Enter' || keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode })
  wc.sendInputEvent({ type: 'keyUp', keyCode })
}
