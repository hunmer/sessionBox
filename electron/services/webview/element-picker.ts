import { nativeImage, type WebContents } from 'electron'

// 在独立世界内保留 DOM 引用，不向网页暴露 IPC 或修改目标元素的描边。
const run = (wc: WebContents, code: string) =>
  wc.executeJavaScriptInIsolatedWorld(1028, [{ code }])

const picker = `(capture => new Promise((resolve, reject) => {
  globalThis.__sessionBoxPicker?.stop()
  const root = document.scrollingElement
  const host = document.createElement('div')
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important;display:block!important;pointer-events:auto!important'
  const shadow = host.attachShadow({ mode: 'closed' })
  const box = document.createElement('div')
  const tip = document.createElement('div')
  box.style.cssText = 'position:fixed;pointer-events:none;box-sizing:border-box;border:2px solid #2684ff;background:#2684ff20;display:none'
  tip.style.cssText = 'position:fixed;left:12px;top:12px;pointer-events:none;background:#172033;color:white;font:12px/20px system-ui;padding:4px 10px;border-radius:6px;white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis'
  tip.textContent = capture ? '点击选择滚动容器 · Esc 取消' : '点击选择元素 · Esc 取消'
  shadow.append(box, tip)
  document.documentElement.append(host)
  const controller = new AbortController()
  const listen = (type, fn) => addEventListener(type, fn, { capture: true, signal: controller.signal })
  const block = e => { e.preventDefault(); e.stopImmediatePropagation() }
  let selected, taking = false, finishFrame, waitMs, panel
  const restore = []
  function stop() {
    controller.abort()
    finishFrame?.()
    host.remove()
    for (const undo of restore) undo()
    delete globalThis.__sessionBoxPicker
    resolve(null)
  }
  globalThis.__sessionBoxPicker = {
    stop,
    async waitForHeight(previous) {
      const end = performance.now() + waitMs
      while (!controller.signal.aborted) {
        if (!selected.isConnected) throw new Error('元素已移除')
        const height = selected.scrollHeight || previous
        if (height !== previous || performance.now() >= end) return height
        await new Promise(done => setTimeout(done, Math.min(100, end - performance.now())))
      }
    },
    async move(x, y) {
      if (!selected.isConnected) throw new Error('滚动容器已移除')
      selected.scrollTo({ left: x, top: y, behavior: 'instant' })
      // 隐藏标签会暂停动画帧，退出时也要唤醒等待中的截图。
      await new Promise(done => {
        finishFrame = done
        requestAnimationFrame(() => requestAnimationFrame(done))
      })
      finishFrame = undefined
      if (!controller.signal.aborted) return { x: selected.scrollLeft, y: selected.scrollTop }
    }
  }
  listen('pagehide', stop)
  listen('keydown', e => {
    if (e.key === 'Escape') { block(e); stop() }
  })
  function find(x, y) {
    let el = document.elementsFromPoint(x, y).find(node => node !== host)
    if (!capture) return el
    for (; el; el = el.parentElement) {
      const style = getComputedStyle(el)
      const scrolls = overflow => el === root || /^(auto|scroll|overlay)$/.test(overflow)
      if (el.clientHeight && el.clientWidth &&
          ((el.scrollHeight > el.clientHeight && scrolls(style.overflowY)) ||
           (el.scrollWidth > el.clientWidth && scrolls(style.overflowX)))) return el
    }
  }
  function draw(el) {
    box.style.display = el ? 'block' : 'none'
    if (!el) { tip.textContent = '此处没有滚动容器 · Esc 取消'; return }
    const r = el === root ? { left:0, top:0, width:innerWidth, height:innerHeight, bottom:innerHeight } : el.getBoundingClientRect()
    Object.assign(box.style, { left:r.left+'px', top:r.top+'px', width:r.width+'px', height:r.height+'px' })
    const name = el.localName + (el.id ? '#' + el.id : '')
    const size = capture ? el.scrollWidth+' × '+el.scrollHeight : Math.round(r.width)+' × '+Math.round(r.height)
    tip.textContent = (selected ? '已选中 ' : '') + name + '  ' + size + (selected ? ' · Esc 退出' : ' · 点击选定')
    tip.style.top = (r.top >= 44 ? r.top - 36 : Math.min(innerHeight - 36, r.bottom + 6)) + 'px'
    tip.style.left = Math.max(4, Math.min(r.left, innerWidth - tip.offsetWidth - 4)) + 'px'
  }
  listen('pointermove', e => {
    if (!selected) draw(find(e.clientX, e.clientY))
  })
  function selectorFor(el) {
    const parts = []
    for (let node = el; node; node = node.parentElement) {
      const id = node.id && '#' + CSS.escape(node.id)
      if (id && document.querySelectorAll(id).length === 1) {
        parts.unshift(id)
        break
      }
      let name = CSS.escape(node.localName)
      if (node.parentElement) {
        const siblings = Array.from(node.parentElement.children).filter(child => child.localName === node.localName)
        if (siblings.length > 1) name += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
      }
      parts.unshift(name)
    }
    return parts.join(' > ')
  }
  function make(parent, tag, css, text = '') {
    const node = document.createElement(tag)
    node.style.cssText = css
    node.textContent = text
    parent.append(node)
    return node
  }
  const surface = 'font:14px/1.5 system-ui;color:#172033;background:white;cursor:default;border:1px solid #d9dee6;border-radius:10px;box-shadow:0 8px 32px #0f172a30;box-sizing:border-box;'
  function button(parent, label, css, action) {
    const btn = make(parent, 'button', 'cursor:pointer;font:inherit;color:inherit;border:0;border-radius:6px;padding:7px 12px;' + css, label)
    btn.type = 'button'
    btn.onclick = e => { if (e.isTrusted) action() }
    return btn
  }
  function showMenu() {
    panel = make(shadow, 'div', surface + 'position:fixed;display:grid;gap:2px;padding:4px;width:150px')
    const item = (label, action) => {
      const btn = button(panel, label, 'text-align:left;background:transparent', action)
      btn.onmouseenter = () => btn.style.background = '#eef4ff'
      btn.onmouseleave = () => btn.style.background = 'transparent'
    }
    item('复制选择器', () => resolve({ copy:'selector', text:selectorFor(selected) }))
    item('复制HTML', () => {
      host.remove()
      resolve({ copy:'html', text:selected.outerHTML })
    })
    item('元素截图', showSettings)
    const r = box.getBoundingClientRect()
    const w = panel.offsetWidth, h = panel.offsetHeight
    const left = r.right + w + 16 <= innerWidth ? r.right + 8 : r.left >= w + 16 ? r.left - w - 8 : r.left
    const top = left !== r.left ? r.top : r.bottom + h + 16 <= innerHeight ? r.bottom + 8 : r.top - h - 8
    panel.style.left = Math.max(8, Math.min(left, innerWidth - w - 8)) + 'px'
    panel.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px'
    panel.firstChild.focus({ preventScroll:true })
  }
  function showSettings() {
    panel?.remove()
    panel = make(shadow, 'div', 'position:fixed;inset:0;background:#0f172a55;display:grid;place-items:center;cursor:default')
    const form = make(panel, 'form', surface + 'width:min(350px,94vw);padding:20px;display:grid;gap:14px')
    form.setAttribute('role','dialog')
    form.setAttribute('aria-label','元素截图')
    make(form, 'strong', 'font-size:16px', '元素截图')
    const label = make(form, 'label', 'display:flex;align-items:center;justify-content:space-between', '等待几秒')
    const input = make(label, 'input', 'width:90px;border:1px solid #cbd5e1;border-radius:6px;padding:6px 10px;font:inherit;color:#172033;background:white')
    Object.assign(input, { type:'number', min:'0', step:'any', required:true, value:'2' })
    make(form, 'div', 'color:#526078;font-size:13px', '滚动到底后，内容高度在设定时间内没有变化才结束截图。加载新内容后重新计时。')
    const footer = make(form, 'div', 'display:flex;justify-content:flex-end;gap:8px')
    button(footer, '取消', 'background:#f1f5f9', stop)
    const confirm = () => {
      if (!input.reportValidity()) return
      waitMs = input.valueAsNumber * 1000
      startCapture()
    }
    button(footer, '开始截图', 'background:#2563eb;color:white', confirm)
    input.onkeydown = e => {
      if (e.isTrusted && e.key === 'Enter') { e.preventDefault(); confirm() }
    }
    form.onsubmit = e => e.preventDefault()
    input.focus({ preventScroll:true })
    input.select()
  }
  // 控件保留焦点和输入行为，选取层上的点击不传给网页。
  for (const type of ['pointerdown','pointerup','mousedown','mouseup','contextmenu','auxclick','click','keydown','keyup']) {
    shadow.addEventListener(type, e => e.stopPropagation())
    if (type !== 'click' && !type.startsWith('key')) host.addEventListener(type, block)
  }
  host.addEventListener('click', e => {
    block(e)
    if (taking || !e.isTrusted) return
    if (selected) { stop(); return }
    selected = find(e.clientX, e.clientY)
    draw(selected)
    if (!selected) return
    box.style.borderColor = '#10b981'
    box.style.background = '#10b98122'
    if (capture) showSettings()
    else showMenu()
  })
  function startCapture() {
    taking = true
    panel.remove()
    tip.remove()
    box.remove()
    try {
      const el = selected
      for (let node = el; node; node = node.parentElement) {
        const left = node.scrollLeft, top = node.scrollTop
        restore.push(() => node.scrollTo({ left, top, behavior:'instant' }))
      }
      const snap = el.style.getPropertyValue('scroll-snap-type')
      const priority = el.style.getPropertyPriority('scroll-snap-type')
      el.style.setProperty('scroll-snap-type','none','important')
      restore.push(() => el.style.setProperty('scroll-snap-type', snap, priority))
      if (el !== root) el.scrollIntoView({ block:'nearest', inline:'nearest', behavior:'instant' })
      const r = el.getBoundingClientRect()
      const x = el === root ? 0 : r.left + (el.clientLeft || 0)
      const y = el === root ? 0 : r.top + (el.clientTop || 0)
      const width = el.clientWidth || Math.ceil(r.width), height = el.clientHeight || Math.ceil(r.height)
      if (!width || !height || !el.isConnected) throw new Error('元素不可见')
      if (x < -1 || y < -1 || x + width > innerWidth + 1 || y + height > innerHeight + 1)
        throw new Error('滚动容器超出窗口')
      resolve({ x, y, width, height, scrollWidth:el.scrollWidth || width, scrollHeight:el.scrollHeight || height })
    } catch (error) { reject(error) }
  }
}))`

export async function cancelElementPicker(wc: WebContents) {
  if (!wc.isDestroyed()) await run(wc, 'globalThis.__sessionBoxPicker?.stop()').catch(() => {})
}

interface ScrollBox extends Electron.Rectangle {
  scrollWidth: number
  scrollHeight: number
}

type ElementCopy = { copy: 'selector' | 'html'; text: string }

export async function pickElement(wc: WebContents, capture: boolean) {
  wc.focus()
  try {
    const result: ScrollBox | ElementCopy | null = await run(wc, `${picker}(${capture})`)
    if (!result) return
    if ('copy' in result) return result
    return await captureContainer(wc, result)
  } finally {
    await cancelElementPicker(wc)
  }
}

async function captureContainer(wc: WebContents, box: ScrollBox) {
  const zoom = wc.getZoomFactor()
  const rect = {
    x: Math.max(0, Math.round(box.x * zoom)), y: Math.max(0, Math.round(box.y * zoom)),
    width: Math.round(box.width * zoom), height: Math.round(box.height * zoom)
  }
  let pixels: Buffer | undefined
  let width = 0, height = 0
  let y = 0
  while (y < box.scrollHeight) {
    for (let x = 0; x < box.scrollWidth; x += box.width) {
      const pos = await run(wc, `globalThis.__sessionBoxPicker?.move(${x}, ${y})`)
      if (!pos) return
      const image = await wc.capturePage(rect)
      const tile = image.toBitmap()
      const size = image.getSize()
      if (!tile.length) throw new Error('截图为空')
      // Electron 在高分屏上可能返回设备像素位图和逻辑尺寸。
      const scale = Math.sqrt(tile.length / (4 * size.width * size.height))
      const w = Math.round(size.width * scale), h = Math.round(size.height * scale)
      const sx = w / box.width, sy = h / box.height
      width = Math.round(box.scrollWidth * sx)
      height = Math.round(box.scrollHeight * sy)
      if (width * height > 64_000_000) throw new Error('截图尺寸过大')
      const bytes = width * height * 4
      if (!pixels || pixels.length < bytes) {
        const next = Buffer.alloc(Math.max(bytes, Math.min(256_000_000, Math.ceil((pixels?.length ?? 0) * 1.5))))
        pixels?.copy(next)
        pixels = next
      }
      // 最后一屏通常与上一屏重叠，仅拼接尚未写入的部分。
      const dx = Math.round(x * sx), dy = Math.round(y * sy)
      const left = dx - Math.round(pos.x * sx), top = dy - Math.round(pos.y * sy)
      const cols = Math.min(w, width - dx), rows = Math.min(h, height - dy)
      if (left < 0 || top < 0 || left + cols > w || top + rows > h || tile.length !== w * h * 4)
        throw new Error('滚动容器尺寸发生变化')
      for (let row = 0; row < rows; row++) {
        const start = ((top + row) * w + left) * 4
        tile.copy(pixels, ((dy + row) * width + dx) * 4, start, start + cols * 4)
      }
    }
    y += box.height
    if (y < box.scrollHeight) continue
    const nextHeight = await run(wc, `globalThis.__sessionBoxPicker?.waitForHeight(${box.scrollHeight})`)
    if (!nextHeight) return
    if (nextHeight === box.scrollHeight) break
    // 重新截取变化前的末屏，避免上次不足一屏时漏掉追加的内容。
    y = Math.floor((Math.min(box.scrollHeight, nextHeight) - 1) / box.height) * box.height
    box.scrollHeight = nextHeight
  }
  if (pixels) return nativeImage.createFromBitmap(pixels.subarray(0, width * height * 4), { width, height }).toPNG()
}
