import type { WebContents } from 'electron'
import type { CursorOptions } from '../../../shared/mcp'

// 指针只在受控页面的隔离世界显示。等待时由合成器移动图层，不向网页发送输入。
const mount = `(idle => {
  if (globalThis.__sessionBoxCursor?.host.isConnected || !document.documentElement) return
  globalThis.__sessionBoxCursor?.dispose()
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'all:initial!important;display:block!important;pointer-events:none!important;position:fixed!important;inset:0 auto auto 0!important;z-index:2147483647!important;direction:ltr!important'
  const root = host.attachShadow({ mode: 'closed' })
  const part = (css, parent = root) => {
    const el = document.createElement('span')
    el.style.cssText = 'position:absolute;pointer-events:none;left:0;top:0;' + css
    parent.append(el)
    return el
  }
  const dots = Array.from({ length: 5 }, (_, i) => part('opacity:0;background:#60a5fa;border-radius:50%;margin:-3px;width:'+(8-i)+'px;height:'+(8-i)+'px'))
  const ring = part('opacity:0;margin:-13px;width:22px;height:22px;border-radius:50%;border:2px solid #60a5fa')
  const group = part('filter:drop-shadow(0 2px 3px #0f172a55)')
  const shape = 'clip-path:polygon(0 0,99% 57%,58% 62%,80% 91%,58% 100%,36% 68%,8% 96%);'
  const arrow = part(shape + 'width:22px;height:26px;background:white;transform-origin:0 0', group)
  part(shape + 'left:2px;top:3.5px;width:15px;height:18px;background:#2563eb', arrow)
  const tag = part('font:600 12px/18px system-ui;color:white;background:#2159d9;border:1px solid #ffffff85;border-radius:5px 12px 12px;padding:2px 8px;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis', group)
  tag.textContent = 'Agent'
  document.documentElement.append(host)
  const transform = (x, y) => 'translate(' + x + 'px,' + y + 'px)'
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const last = globalThis.__sessionBoxPoint
  let x = last?.x ?? innerWidth / 2, y = last?.y ?? innerHeight / 2
  function place(path, duration, label) {
    for (const animation of group.getAnimations()) animation.cancel()
    const dest = path.at(-1)
    x = dest.x
    y = dest.y
    const left = x > innerWidth - 215, above = y > innerHeight - 64
    arrow.style.transform = 'scale(' + (x > innerWidth - 24 ? -1 : 1) + ',' + (y > innerHeight - 28 ? -1 : 1) + ')'
    tag.style.translate = (left ? 'calc(-100% - 12px)' : '16px') + (above ? ' -34px' : ' 20px')
    tag.textContent = label ? 'Agent · ' + label : 'Agent'
    group.style.transform = transform(x,y)
    if (duration && !reduced.matches) {
      const frames = path.map(p => ({transform: transform(p.x,p.y)}))
      group.animate(frames, {duration})
      dots.forEach((dot,i) => {
        for (const a of dot.getAnimations()) a.cancel()
        dot.animate(frames, {duration,delay: (i+1)*16})
        dot.animate([{opacity:0},{opacity:.75-i*.1,offset:.25},{opacity:0}], {duration,delay:(i+1)*16})
      })
    }
    if (idle && !reduced.matches) {
      const dx = x > innerWidth / 2 ? -14 : 14
      const dy = y > innerHeight / 2 ? -9 : 9
      const rest = transform(x, y)
      group.animate([
        {transform:rest}, {transform:transform(x+dx,y+dy),offset:.17},
        {transform:transform(x+dx,y+dy),offset:.35}, {transform:transform(x+dx*.4,y+dy*1.5),offset:.49},
        {transform:transform(x+dx*.4,y+dy*1.5),offset:.68}, {transform:rest,offset:.85}, {transform:rest}
      ].map(frame => ({...frame, easing:'ease-in-out'})), {duration:6300, delay:duration+650, iterations:Infinity})
    }
  }
  const resize = () => place([{x:Math.max(0,Math.min(x,innerWidth-1)),y:Math.max(0,Math.min(y,innerHeight-1))}],0)
  globalThis.__sessionBoxCursor = {
    host, arrow, tag, place,
    position() {
      const r = group.getBoundingClientRect()
      return {x:r.x, y:r.y}
    },
    click() {
      const at = transform(x,y)
      ring.animate([{transform:at+' scale(.35)',opacity:1},{transform:at+' scale(1.9)',opacity:0}], {duration:360})
    },
    dispose() {
      removeEventListener('resize', resize)
      host.remove()
      delete globalThis.__sessionBoxCursor
    }
  }
  addEventListener('resize', resize)
  resize()
})`

export async function setAgentPointer(wc: WebContents, active: boolean, options?: CursorOptions): Promise<void> {
  if (wc.isDestroyed()) return
  const idle = options?.humanize !== false && options?.idleMotion !== false
  const code = active ? `${mount}(${idle})` : 'globalThis.__sessionBoxCursor?.dispose()'
  try {
    await wc.executeJavaScriptInIsolatedWorld(1027, [{ code }])
  } catch {
    // 页面导航时上下文可能已释放，新文档会在 dom-ready 时重新挂载。
  }
}
