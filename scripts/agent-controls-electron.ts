// pnpm exec electron "scripts/agent-controls-electron.ts" — 离线验证页内控制栏。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { app, BrowserWindow, WebContentsView } = require('electron') as typeof import('electron')
app.setPath('userData', mkdtempSync(join(app.getPath('temp'), 'sessionbox-controls-')))
app.dock?.hide()
const timeout = setTimeout(() => app.exit(1), 15_000)

async function waitFor(check: () => boolean | Promise<boolean>, reason: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await delay(30)
  }
  assert.fail(reason)
}

app.whenReady().then(async () => {
  const { AgentControls } = await import('../electron/services/webview/agent-controls.ts')
  const win = new BrowserWindow({ show: false, frame: false, width: 1024, height: 680 })
  // 原生子视图需要一个可提交帧的宿主，不激活测试窗口。
  win.setOpacity(0.01)
  win.showInactive()
  const page = new WebContentsView()
  win.contentView.addChildView(page)
  const wide = { x: 117, y: 52, width: 864, height: 580 }
  const narrow = { x: 230, y: 82, width: 300, height: 396 }
  page.setBounds(wide)
  await page.webContents.loadURL('data:text/html,' + encodeURIComponent(
    '<body style="height:3000px"><h1>SessionBox</h1><p>Offline scroll test</p></body>'
  ))
  const actions: string[] = []
  const count = win.contentView.children.length
  const controls = new AgentControls(win, action => {
    actions.push(action)
    if (action === 'stop') controls.destroy()
  })
  mkdirSync('tmp', { recursive: true })

  async function check(bounds: Electron.Rectangle, mode: 'agent' | 'user', action: string) {
    page.setBounds(bounds)
    controls.update(bounds, mode)
    assert.equal(win.contentView.children.length, count + 1)
    const bar = win.contentView.children.at(-1)
    assert.ok(bar instanceof WebContentsView && bar !== page && bar.getVisible())
    const wc = bar.webContents
    const toggle = mode === 'agent' ? '接管浏览器' : '交还 Agent'
    await waitFor(() => wc.executeJavaScript(`
      document.body?.innerText.includes('${toggle}') && document.body.innerText.includes('取消控制')
    `), '控制按钮未显示')
    const rect = bar.getBounds()
    const gap = bounds.y + bounds.height - rect.y - rect.height
    assert.ok(rect.width <= bounds.width && rect.y >= bounds.y)
    assert.ok(gap >= 0 && gap <= 40, '控制栏应处于页面底部')
    assert.ok(Math.abs(rect.x + rect.width / 2 - bounds.x - bounds.width / 2) <= 1, '控制栏应居中')
    await page.webContents.executeJavaScript('scrollBy(0, 150)')
    assert.deepEqual(bar.getBounds(), rect)
    const label = action === 'stop' ? '取消控制' : toggle
    const point = await wc.executeJavaScript(`
      (() => {
        const buttons = [...document.querySelectorAll('button, [role=button], a')]
        const target = buttons.find(el => el.innerText.includes('${label}'))
        const r = target.getBoundingClientRect()
        if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return null
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })()
    `)
    assert.ok(point, '按钮应完整可见')
    // 等原生子视图提交布局变化后的首帧。
    await delay(120)
    const image = await wc.capturePage()
    assert.ok(!image.isEmpty())
    writeFileSync(`tmp/agent-controls-${mode}-${bounds.width}.png`, image.toPNG())
    const previous = actions.length
    wc.sendInputEvent({ type: 'mouseMove', ...point })
    for (const type of ['mouseDown', 'mouseUp'] as const) {
      wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    }
    await waitFor(() => actions.length > previous, '点击未触发 ' + action)
    assert.deepEqual(actions.slice(previous), [action])
    console.log({ mode, action, bounds, rect })
    return wc
  }

  const first = await check(wide, 'agent', 'takeover')
  controls.hide()
  assert.equal(win.contentView.children.at(-1)?.getVisible(), false)
  assert.equal(await check(narrow, 'user', 'resume'), first, '关闭菜单后复用原控制条')
  const wc = await check(wide, 'agent', 'stop')
  assert.equal(win.contentView.children.length, count)
  await waitFor(() => wc.isDestroyed(), '取消后应销毁控制栏')
  // 重新进入已交给用户的任务页，首帧应可交还，取消也必须有效。
  await check(wide, 'user', 'stop')
  assert.equal(win.contentView.children.length, count)
  assert.ok(!page.webContents.isDestroyed())
  page.webContents.close()
  win.destroy()
  clearTimeout(timeout)
  console.log('页内控制栏位置、滚动、接管、交还和取消通过')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
