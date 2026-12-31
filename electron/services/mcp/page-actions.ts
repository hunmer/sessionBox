import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

export const actionSchema = z.object({
  op: z.enum(['move', 'click', 'fill', 'press', 'scroll', 'wait']),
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
    case 'fill': return target && a.text != null
    default: return target
  }
}, 'Use ref OR x,y for move/click/fill. Supply fill.text, press.key, scroll.dy or wait.ms.')

type Action = z.infer<typeof actionSchema>
type Point = { x: number; y: number }

// 保持页面引用和鼠标状态在独立 JS 世界中。外部参数只通过 JSON 传入。
function inPage<T>(wc: Electron.WebContents, body: string, arg: unknown = null): Promise<T> {
  const code = `(arg => { ${body}\n})(${JSON.stringify(arg)})`
  return wc.executeJavaScriptInIsolatedWorld(1027, [{ code }])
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
      if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth ||
          !r.width || !r.height || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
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
      }
      out += (out ? '\n' : '') + line
      if (out.length >= arg.limit) return out.slice(0, arg.limit - 1) + '…'
    }
    return out
  `, { limit: Math.min(12000, Math.max(1, Math.floor(limit))), id: (++snapshotId).toString(36) })
}

// 光标、拖尾和点击波纹由合成器动画完成，每次操作只传一个终点。
const showPointer = `
  let cursor = globalThis.__sessionBoxCursor
  if (!cursor?.host.isConnected) {
    const host = document.createElement('div')
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'all:initial;pointer-events:none!important;position:fixed!important;inset:0 auto auto 0!important;z-index:2147483647!important;filter:drop-shadow(0 1px 2px #17255499)'
    const root = host.attachShadow({ mode: 'closed' })
    const part = css => {
      const el = document.createElement('span')
      el.style.cssText = 'position:absolute;pointer-events:none;left:0;top:0;' + css
      root.append(el)
      return el
    }
    const dots = Array.from({ length: 5 }, () => part('margin:-4px;width:8px;height:8px;border-radius:50%;background:#60a5fa'))
    const arrow = part('width:20px;height:24px;background:#2563eb;clip-path:polygon(0 0,100% 58%,56% 60%,80% 95%,61% 100%,39% 65%,10% 94%)')
    const tag = part('font:600 12px/18px system-ui;color:white;background:#111827ed;border-radius:10px;padding:3px 9px;white-space:nowrap;max-width:210px;overflow:hidden;text-overflow:ellipsis')
    const ring = part('margin:-13px;width:22px;height:22px;border-radius:50%;border:2px solid #60a5fa')
    document.documentElement.append(host)
    cursor = globalThis.__sessionBoxCursor = { host, arrow, dots, tag, ring, x: innerWidth / 2, y: innerHeight / 2 }
  }
  const { host, arrow, dots, ring, tag } = cursor
  const translate = (x,y) => 'translate(' + x + 'px,' + y + 'px)'
  const path = [{ transform: translate(cursor.x, cursor.y) }, { transform: translate(x,y) }]
  for (const el of [arrow, tag, ...dots]) {
    const duration = 100 + 18 * (dots.indexOf(el) + 1)
    el.style.transform = path[1].transform
    el.animate(path, { duration, easing: 'ease-out' })
  }
  dots.forEach((dot, i) => { dot.style.opacity = String(0.8 - i * 0.13) })
  tag.textContent = arg.label || ({ move: '移动', click: '点击', fill: '填写', scroll: '滚动', press: '按键' })[arg.op]
  tag.style.translate = (x > innerWidth - 200 ? 'calc(-100% - 8px)' : '16px') + (y > innerHeight - 50 ? ' -30px' : ' 20px')
  ring.style.opacity = '0'
  if (arg.op === 'click') ring.animate([
    { transform: translate(x,y) + ' scale(.4)', opacity: 1 },
    { transform: translate(x,y) + ' scale(2)', opacity: 0 }
  ], { duration: 420, delay: 100 })
  host.style.opacity = '0'
  host.animate([{opacity: 1}, {opacity: 1, offset: .75}, {opacity: 0}], 1450)
  cursor.x = x
  cursor.y = y
  cursor.target = new WeakRef(el)
`

export function clearPointer(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return
  void inPage(wc, 'globalThis.__sessionBoxCursor?.host.remove(); delete globalThis.__sessionBoxCursor; delete globalThis.__sessionBoxRefs').catch(() => {})
}

const locate = `
  let x = arg.x ?? innerWidth / 2, y = arg.y ?? innerHeight / 2
  const target = globalThis.__sessionBoxRefs?.get(arg.ref)?.deref()
  let hit
  if (arg.ref) {
    if (!target?.isConnected) throw Error('Stale ref. Snapshot again.')
    // 跨行链接的整体中心可能落在行尾的空白处，逐段寻找可见且未被遮挡的落点。
    for (const r of target.getClientRects()) {
      const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
      const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
      if (right <= left || bottom <= top) continue
      x = (left + right) / 2
      y = (top + bottom) / 2
      const node = document.elementFromPoint(x, y)
      if (target.contains(node)) { hit = node; break }
    }
  } else hit = document.elementFromPoint(x, y)
  if (!hit) throw Error('Target outside viewport or covered. Snapshot again.')
  const el = target || hit
  if (el.disabled && arg.op !== 'move') throw Error('Target disabled')
`

const focus = `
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

export async function runAction(wc: Electron.WebContents, action: Action, assertControl: () => void, displayScale = 1): Promise<void> {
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
  const args = { op, ref, x, y, label, dy }
  if (op !== 'press' || ref || x != null) {
    const location = await inPage<Point & { visible: boolean; dpr: number }>(wc,
      locate + showPointer + 'return {x,y,visible:document.visibilityState === "visible",dpr:devicePixelRatio}', args)
    assertControl()
    // 原生输入直接定位到 guest，避免后台 CDP 等待绘制帧或将键盘输入送到宿主。
    // 隐藏 webview 的 getZoomFactor 可能已更新，页面还保持旧布局。按实际像素比换算。
    const zoom = location.dpr / displayScale
    const point = { x: Math.round(location.x * zoom), y: Math.round(location.y * zoom) }
    wc.sendInputEvent({ type: 'mouseMove', ...point })
    assertControl()
    if (op === 'move') return
    if (op === 'scroll') {
      await inPage(wc, locate + scroll, args)
      return
    }
    // 悬停可能使菜单展开或页面跳转。重新验证目标并拒绝点到其他元素。
    if (location.visible) {
      await delay(100)
      assertControl()
    }
    const validate = `
      const cursor = globalThis.__sessionBoxCursor
      if (devicePixelRatio !== arg.dpr || cursor?.target.deref() !== el || cursor.x !== x || cursor.y !== y) throw Error('Target moved. Snapshot again.')
    `
    await inPage(wc, locate + validate + (op === 'click' ? '' : focus), { ...args, dpr: location.dpr })
    assertControl()
    if (op === 'click') {
      const left = { ...point, button: 'left' as const, clickCount: 1 }
      wc.sendInputEvent({ type: 'mouseDown', ...left })
      wc.sendInputEvent({ type: 'mouseUp', ...left })
      return
    }
  }
  if (op === 'fill' && text) return wc.insertText(text)
  const keyCode = op === 'fill' ? 'Backspace' : key!.replace(/^Arrow/, '')
  wc.sendInputEvent({ type: 'keyDown', keyCode })
  if (keyCode === 'Enter' || keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode })
  wc.sendInputEvent({ type: 'keyUp', keyCode })
}
