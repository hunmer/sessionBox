// pnpm exec electron "scripts/mcp-electron.ts" — 离线验证真实 Chromium 的后台输入。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { clearPointer, runAction, snapshot } from '../electron/services/mcp/page-actions.ts'
import { setAgentGlow } from '../electron/services/webview/agent-glow.ts'

const require = createRequire(import.meta.url)
const { app, BrowserWindow, WebContentsView, screen } = require('electron') as typeof import('electron')
app.setPath('userData', join(app.getPath('temp'), `sessionbox-mcp-test-${process.pid}`))
app.dock?.hide()
const data = (html: string) => 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
const page = data(`<h1>本地测试</h1><input id="field" placeholder="姓名">
  <button onclick="document.querySelector('h1').textContent=field.value">提交</button>
  <div><a href="#" onclick="event.preventDefault();window.linkClick=event.isTrusted">一条在两行展示的很长很长的新闻标题<br>详情</a></div>
  <div style="height:3000px"></div>
  <script>document.addEventListener('keydown', e => window.pressed = e.isTrusted && e.key)</script>`)

async function check(wc: Electron.WebContents, scale: number) {
  await wc.loadURL(page)
  const isolated = (code: string) => wc.executeJavaScriptInIsolatedWorld(1027, [{ code }])
  const content = async () => (await snapshot(wc)).replace(/@\w+\./g, '@')
  const before = await content()
  await setAgentGlow(wc, true)
  assert.equal(await isolated(`
    globalThis.firstGlow = globalThis.__sessionBoxGlow
    firstGlow?.isConnected && firstGlow.getAttribute('aria-hidden') === 'true' &&
      getComputedStyle(firstGlow).pointerEvents === 'none' && firstGlow.shadowRoot === null
  `), true)
  await setAgentGlow(wc, true)
  assert.equal(await isolated('globalThis.__sessionBoxGlow === firstGlow'), true)
  assert.equal(await content(), before)
  const run = (action: Parameters<typeof runAction>[1]) => runAction(wc, action, () => {}, scale)
  for (const zoom of [1, 1.25]) {
    wc.setZoomFactor(zoom)
    const state = await snapshot(wc)
    const [input, button, link] = state.match(/@\w+\.\w+/g) ?? []
    assert.ok(input && button && link, '隐藏标签需要非零视口')
    const text = '验证' + zoom
    await run({ op: 'fill', ref: input, text })
    await run({ op: 'press', key: 'Enter' })
    await run({ op: 'click', ref: button })
    assert.equal(await wc.executeJavaScript('window.pressed'), 'Enter')
    assert.equal(await wc.executeJavaScript("document.querySelector('h1').textContent"), text)
    await run({ op: 'click', ref: link })
    assert.equal(await wc.executeJavaScript('window.linkClick'), true)
    await run({ op: 'scroll', dy: 350 })
    assert.equal(await wc.executeJavaScript('scrollY'), 350)
    await run({ op: 'scroll', dy: -350 })
    const pointer = () => isolated('!!globalThis.__sessionBoxCursor?.host.isConnected')
    assert.equal(await pointer(), true)
    clearPointer(wc)
    assert.equal(await pointer(), false)
    assert.equal(await isolated('firstGlow.isConnected'), true)
  }
  await setAgentGlow(wc, false)
  assert.equal(await isolated('!firstGlow.isConnected && !globalThis.__sessionBoxGlow'), true)
}

const timeout = setTimeout(() => app.exit(1), 20_000)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1340, height: 900, webPreferences: { webviewTag: true } })
  const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor
  const attached = new Promise<Electron.WebContents>(resolve =>
    win.webContents.once('did-attach-webview', (_, wc) => wc.once('did-finish-load', () => resolve(wc))))
  await win.loadURL(data('<webview src="about:blank" style="display:flex;visibility:hidden;width:1280px;height:800px"></webview>'))
  await check(await attached, scale)
  const view = new WebContentsView()
  win.contentView.addChildView(view)
  view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
  view.setVisible(false)
  await check(view.webContents, scale)
  view.webContents.close()
  win.destroy()
  clearTimeout(timeout)
  console.log('webview 和 WebContentsView 输入、滚动、缩放、轨迹清理与流光开关通过')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
