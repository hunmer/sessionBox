import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import test from 'node:test'
import { load } from './load.mjs'

const noop = () => {}
const types = load('electron/services/webview/types.ts')

function start({ lock = true, selector = false, argv = [] } = {}) {
  const calls = []
  const handlers = new Map()
  const privileged = new Set()
  let ready = false
  let minimize = false
  let win
  const app = Object.assign(new EventEmitter(), {
    setAsDefaultProtocolClient: noop, getPath: () => '.',
    requestSingleInstanceLock: () => lock, quit: () => calls.push('quit'),
    whenReady: () => ({ then(callback) { ready = true; callback() } }),
  })
  const protocol = {
    registerSchemesAsPrivileged(entries) {
      assert.equal(ready, false)
      for (const entry of entries) privileged.add(entry.scheme)
    },
    handle: (scheme, callback) => handlers.set(scheme, callback),
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), { isLoading: () => false })
      win = this
    }
    static getAllWindows() { return [win] }
    isDestroyed() { return false }
    isMinimized() { return true }
    restore() { calls.push('restore') }
    show() { calls.push('show') }
    focus() { calls.push('focus') }
    isMaximized() { return true }
    hide() { calls.push('hide') }
    loadFile() {}
  }
  load('electron/main.ts', {
    path,
    electron: { app, protocol, BrowserWindow, crashReporter: { start: noop }, session: {}, nativeImage: { createFromPath: noop } },
    '@electron-toolkit/utils': { electronApp: { setAppUserModelId: noop } },
    './bootstrap': { IS_PROFILE_SELECTOR: selector },
    './services/recording-links': { confirmRecordingImport: (parent, data) => calls.push(['confirm', parent === win, data.preset.name]) },
    './services/application-menu': { configureApplicationMenu: noop },
    './services/logger': { initFileLogger: noop },
    './services/procm': { initProcmConsole: noop },
    './utils/user-agent': { setupUserAgent: noop, installClientHintsRewrite: noop },
    './services/crash-guard': { initCrashGuard: noop },
    './services/extensions': { prepareUserScriptPreferences: noop },
    './services/default-browser': { ensureWindowsBrowserRegistration: noop },
    './services/migration': { migrateBookmarksAndPasswords: noop },
    './ipc': { registerIpcHandlers: noop },
    './ipc/download': { registerDownloadIpcHandlers: noop },
    './ipc/profile': { registerProfileIpcHandlers: noop },
    './services/plugin-manager': { pluginManager: { loadAll: () => calls.push('plugins'), setMainWindow: noop } },
    './services/webview-manager': { ...types, webviewManager: { setFreezeMinutes: noop, setMainWindow: noop, getMainWindow: () => win, getActiveTabId: noop } },
    './services/store': {
      getWindowState: () => ({ width: 1280, height: 800 }), getMinimizeOnClose: () => minimize,
      getTabFreezeMinutes: noop, getMcpEnabled: noop,
    },
    './composables/useAutoUpdater': { getAutoUpdater: () => ({ setMainWindow: noop }) },
    './services/favicon-cache': { ensureIconDir: noop },
    './services/tray': { trayManager: { init: noop } },
    './services/shortcut-manager': { registerGlobalShortcuts: () => calls.push('shortcuts') },
  }, { __dirname: '.', global: {}, process: { on: noop, argv, env: {} }, console: { info: noop }, setTimeout: noop })
  function close(setting) {
    minimize = setting
    win.emit('close', { preventDefault: () => calls.push('prevent') })
  }
  return { app, win, calls, handlers, privileged, close }
}

test('重复启动直接退出，选择页不启动插件、快捷键或托盘隐藏', () => {
  const duplicate = start({ lock: false })
  assert.deepEqual(duplicate.calls, ['quit'])
  assert.equal(duplicate.win, undefined)
  const selector = start({ selector: true })
  selector.close(true)
  assert.deepEqual(selector.calls, [])
})

test('主窗口无边框透明，仅启用 minimizeOnClose 时拦截关闭', () => {
  const { win, calls, close } = start()
  assert.equal(win.options.frame, false)
  assert.equal(win.options.transparent, true)
  close(false)
  assert.deepEqual(calls, ['plugins', 'shortcuts'])
  close(true)
  assert.deepEqual(calls.slice(2), ['prevent', 'hide'])
})

test('就绪前声明自定义协议，默认与容器会话对屏蔽协议都返回 204', () => {
  const { handlers, privileged } = start()
  const isolated = new Map()
  const blocked = load('electron/services/webview/blocked-protocols.ts', { './types': types })
  blocked.registerBlockedProtocolHandlers({ protocol: { handle: (name, fn) => isolated.set(name, fn) } })
  assert.ok(privileged.has('account-icon'))
  assert.ok(isolated.has('magnet'))
  assert.deepEqual(new Set(handlers.keys()), new Set([...privileged, ...isolated.keys()]))
  for (const [name, fn] of isolated) {
    assert.equal(fn().status, 204)
    assert.equal(handlers.get(name)().status, 204)
  }
})

test('录制链接在启动、重复启动和 macOS 打开链接时均唤起主窗口并请求确认', () => {
  const link = 'sessionbox://json?data=' + encodeURIComponent(JSON.stringify({ action: 'importRecording', preset: { name: '测试' } }))
  const { app, win, calls } = start({ argv: [link] })
  calls.length = 0
  win.webContents.isLoading = () => true
  app.emit('open-url', { preventDefault: noop }, link)
  assert.deepEqual(calls, [])
  win.webContents.isLoading = () => false
  win.webContents.emit('did-finish-load')
  const expected = ['restore', 'show', 'focus', ['confirm', true, '测试']]
  assert.deepEqual(calls.splice(0), expected)
  app.emit('second-instance', {}, [link])
  assert.deepEqual(calls.splice(0), expected)
  app.emit('open-url', { preventDefault: noop }, link)
  assert.deepEqual(calls.splice(0), expected)
})
