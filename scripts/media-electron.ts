// pnpm exec electron scripts/media-electron.ts — 本地静音视频流，不访问外部站点。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { detectMedia, controlMedia, mediaArtwork } from '../electron/services/webview/media.ts'

const require = createRequire(import.meta.url)
const { app, BrowserWindow } = require('electron') as typeof import('electron')
app.setPath('userData', mkdtempSync(join(app.getPath('temp'), 'sessionbox-media-')))
app.dock?.hide()
setTimeout(() => app.exit(1), 15000)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
  const wc = win.webContents
  await win.loadURL('data:text/html,<title>Media fixture</title><video muted></video>')
  await wc.executeJavaScript(`(async () => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    const video = document.querySelector('video')
    setInterval(() => ctx.fillRect(0, 0, 200, 100), 50)
    video.srcObject = canvas.captureStream(20)
    await video.play()
  })()`, true)
  const target = await detectMedia(wc)
  assert.ok(target)
  assert.equal(target.state.title, 'Media fixture')
  assert.equal(target.state.paused, false)
  const art = await mediaArtwork(target)
  assert.ok(art.startsWith('data:image/jpeg;base64,'))
  if (['darwin', 'win32'].includes(process.platform)) {
    const update = require('../native/media/build/Release/media.node')
    for (const paused of [false, true]) {
      update(win.getNativeWindowHandle(), () => {}, target.state.title, 'SessionBox', paused, Buffer.from(art.split(',')[1], 'base64'))
    }
    update()
  }
  assert.ok(await controlMedia(target, 'pause'))
  assert.equal(await wc.executeJavaScript('document.querySelector("video").paused'), true)
  assert.ok(await controlMedia(target, 'play'))
  assert.equal(await wc.executeJavaScript('document.querySelector("video").paused'), false)
  assert.ok(target.state.canPip)
  assert.ok(await controlMedia(target, 'pip'))
  assert.ok((await detectMedia(wc))?.state.pip)
  assert.ok(await controlMedia(target, 'pip'))
  assert.equal((await detectMedia(wc))?.state.pip, false)
  console.log('PASS media detection, artwork, native session, pause, play and picture-in-picture')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
