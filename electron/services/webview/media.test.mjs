import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(document) {
  const source = readFileSync(new URL('./media.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  new Function('exports', outputText)(exports)
  const inspectMedia = new Function('document', 'navigator', 'return ' + exports.inspectMedia)
  return { inspectMedia: inspectMedia(document, { mediaSession: { metadata: { title: '当前视频' } } }) }
}

test('优先选择有声播放内容，跳过尚未播放的媒体，限制快进范围并切换画中画', async () => {
  const video = { tagName: 'VIDEO', readyState: 4, currentTime: 14, duration: 20, paused: false,
    volume: 1, videoWidth: 800, videoHeight: 600, pause() { this.paused = true },
    async play() { this.paused = false }, async requestPictureInPicture() { doc.pictureInPictureElement = this } }
  const items = [{ ...video, paused: true, currentTime: 0 }, { ...video, muted: true }, video]
  const doc = { querySelectorAll: () => items, pictureInPictureEnabled: true,
    async exitPictureInPicture() { this.pictureInPictureElement = null } }
  const { inspectMedia } = load(doc)
  const state = await inspectMedia()
  assert.equal(state.index, 2)
  assert.equal(state.title, '当前视频')
  await inspectMedia(2, 'seek', 24)
  assert.equal(video.currentTime, 20)
  await inspectMedia(2, 'pause')
  assert.equal(video.paused, true)
  await inspectMedia(2, 'play')
  assert.equal(video.paused, false)
  await inspectMedia(2, 'pip')
  assert.equal(doc.pictureInPictureElement, video)
  await inspectMedia(2, 'pip')
  assert.equal(doc.pictureInPictureElement, null)
  items.length = 1
  assert.equal(await inspectMedia(), null)
})

test('切换标签后忽略旧页面的迟到结果，系统播放键只控制当前页', async () => {
  const source = readFileSync(new URL('../../ipc/media.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const handlers = {}
  const event = { sender: { send() {} } }
  let resolveOld, callback
  const commands = []
  const win = { webContents: event.sender, isDestroyed: () => false, getNativeWindowHandle: () => Buffer.alloc(8) }
  const target = id => ({ frame: { top: id, isDestroyed: () => false }, state: { title: id, paused: false, artwork: '', artist: '' } })
  const mocks = {
    electron: { ipcMain: { handle: (name, fn) => { handlers[name] = fn } }, app: { on() {} } },
    'node:path': { join: () => 'native' },
    '../services/webview-manager': { webviewManager: { getMainWindow: () => win, getWebContents: id => ({ mainFrame: id }) } },
    '../services/webview/media': {
      detectMedia: wc => wc.mainFrame === 'old' ? new Promise(resolve => { resolveOld = resolve }) : target(wc.mainFrame),
      controlMedia: (item, cmd) => { commands.push([item.state.title, cmd]); return true },
      mediaArtwork: () => '',
    },
    native: (_, fn) => { callback = fn },
  }
  const exports = {}
  new Function('exports', 'require', '__dirname', 'process', outputText)(exports, id => mocks[id], '.', { platform: 'darwin' })
  exports.registerMediaHandlers()
  const watch = id => handlers['tab:watchMedia'](event, id)
  try {
    watch('old')
    watch('new')
    resolveOld(target('old'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(await handlers['tab:controlMedia'](event, 'old', 'play'), false)
    callback('toggle')
    assert.deepEqual(commands, [['new', 'pause']])
  } finally { watch(null) }
  assert.equal(callback, undefined)
})
