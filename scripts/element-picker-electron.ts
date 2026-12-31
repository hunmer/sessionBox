// pnpm exec electron "scripts/element-picker-electron.ts" — 本地滚动容器，不访问外部页面。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const { app, BrowserWindow, nativeImage } = createRequire(import.meta.url)('electron') as typeof import('electron')
app.setPath('userData', mkdtempSync(join(app.getPath('temp'), 'sessionbox-picker-')))
app.dock?.hide()
setTimeout(() => app.exit(1), 15000)

app.whenReady().then(async () => {
  const { pickElement, cancelElementPicker } = await import('../electron/services/webview/element-picker.ts')
  const win = new BrowserWindow({ frame: false, show: false, width: 600, height: 400 })
  win.setOpacity(0.01)
  win.showInactive()
  const wc = win.webContents
  await wc.loadURL('data:text/html,' + encodeURIComponent(`<!doctype html>
    <style>
      body { margin: 0; background: #fff }
      #list { margin: 48px; border: 4px solid black; overflow: auto; scrollbar-width: none; width: 200px; height: 120px }
      #list div { height: 94px }
    </style>
    <div id="list" onclick="window.clicked=true">
      <div style="background:red"></div><div style="background:lime"></div><div style="background:blue"></div>
    </div><script>list.scrollTop = 33</script>`))
  const page = (code: string) => wc.executeJavaScript(code)
  const active = () => wc.executeJavaScriptInIsolatedWorld(1028, [{ code: '!!globalThis.__sessionBoxPicker' }])
  async function key(keyCode: string) {
    wc.sendInputEvent({ type: 'keyDown', keyCode })
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' })
    wc.sendInputEvent({ type: 'keyUp', keyCode })
    await delay(35)
  }
  async function click(checkOutline = false) {
    for (let i = 0; i < 50 && !await active(); i++) await delay(20)
    assert.ok(await active())
    const point = { x: 100, y: 90 }
    wc.sendInputEvent({ type: 'mouseMove', ...point })
    if (checkOutline) {
      await delay(60)
      const edge = (await wc.capturePage({ x: 52, y: 90, width: 1, height: 1 })).toBitmap()
      assert.ok(edge[0] > edge[2], '悬浮显示蓝色描边')
    }
    wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    await delay(60)
  }
  const selection = pickElement(wc, false)
  await click(true)
  assert.equal(await page('!!window.clicked'), false)
  assert.ok(await active())
  const locked = (await wc.capturePage({ x: 52, y: 90, width: 1, height: 1 })).toBitmap()
  assert.ok(locked[1] > locked[0], '选定后显示绿色描边')
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  await selection
  assert.equal(await active(), false)

  const canceled = pickElement(wc, true)
  await cancelElementPicker(wc)
  assert.equal(await canceled, undefined)

  for (const copy of ['selector', 'html']) {
    const action = pickElement(wc, false)
    await click()
    if (copy === 'html') {
      await key('Tab')
      await key('Enter')
    } else {
      // 菜单在第一项右侧，以真实鼠标点选“复制选择器”。
      const point = { x: 320, y: 42 }
      wc.sendInputEvent({ type: 'mouseMove', ...point })
      wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    }
    const result = await action
    assert.ok(result && 'copy' in result)
    assert.equal(result.copy, copy)
    if (copy === 'selector') {
      assert.ok(await page(`document.querySelector(${JSON.stringify(result.text)}) === list.firstElementChild`))
    } else {
      assert.equal(result.text, await page('list.firstElementChild.outerHTML'))
    }
  }
  const single = pickElement(wc, false)
  await click()
  await key('Tab')
  await key('Tab')
  await key('Enter')
  await wc.insertText('0.1')
  await key('Enter')
  const red = await single
  assert.ok(Buffer.isBuffer(red))
  const size = nativeImage.createFromBuffer(red).getSize()
  assert.equal(size.height * 200, size.width * 94)
  assert.equal(await page('list.scrollTop'), 33)

  const stopped = pickElement(wc, true)
  await click()
  await key('Enter')
  await delay(180)
  assert.equal(await page('list.scrollTop'), 162)
  await key('Escape')
  assert.equal(await stopped, undefined)
  assert.equal(await page('list.scrollTop'), 33)

  const shot = pickElement(wc, true)
  await click()
  assert.equal(await page('list.scrollTop'), 33)
  await wc.insertText('0.2')
  await key('Enter')
  const png = await shot
  assert.ok(Buffer.isBuffer(png))
  const image = nativeImage.createFromBuffer(png)
  const { width, height } = image.getSize()
  assert.equal(height * 200, width * 282)
  const data = image.toBitmap()
  const colors = ['0000ffff', '00ff00ff', 'ff0000ff'].map(hex => Buffer.from(hex, 'hex'))
  for (let row = 0; row < height; row++) {
    const start = (row * width + Math.floor(width / 2)) * 4
    const expected = colors[Math.floor(3 * row / height)]
    // 系统色彩转换可能有 1 个色阶的舍入差异。
    assert.ok(expected.every((v, i) => Math.abs(data[start + i] - v) <= 1), 'row ' + row)
  }
  assert.equal(await page('list.scrollTop'), 33)
  assert.equal(await page('!!window.clicked'), false)
  assert.equal(await active(), false)
  await page(`
    let remaining = 2
    list.onscroll = () => {
      if (list.scrollTop + list.clientHeight === list.scrollHeight && remaining > 0) {
        remaining--
        setTimeout(() => {
          list.append(list.firstElementChild.cloneNode(true))
          window.lastChange = performance.now()
        }, 150)
      }
    }
    true
  `)
  const growing = pickElement(wc, true)
  await click()
  await wc.insertText('0.3')
  await key('Enter')
  const extended = await growing
  assert.ok(Buffer.isBuffer(extended))
  assert.ok(await page('performance.now() - lastChange >= 300'))
  const finalSize = nativeImage.createFromBuffer(extended).getSize()
  assert.equal(finalSize.height * 200, finalSize.width * 470)
  assert.equal(await page('list.scrollTop'), 33)
  console.log('通过：悬浮与选定、菜单复制、单元素截图、取消、逐行像素、连续加载、等待时间和滚动恢复')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
