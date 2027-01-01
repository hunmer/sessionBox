import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import ts from 'typescript'
import * as path from 'node:path'

// 保留实际的 IPC、配置查询与视图逻辑，在 Electron 边界统计读盘和消息次数。
function createHarness({
  removeTab = () => {}, chooseLogin = () => 1,
  showSaveDialog, writeFile, writeClipboard, writeText,
  completeExternalBrowserAuth = async () => ({ ok: true, cookieCount: 1 }),
} = {}) {
  const data = {
    tabs: [], pages: [{ id: 'page', containerId: 'c', groupId: 'g', url: 'https://home.test' }],
    containers: [{ id: 'c' }], groups: [{ id: 'g', proxyId: 'group' }],
    proxies: ['group', 'container', 'page', 'override'].map(id => ({ id, name: id })),
  }
  let reads = 0
  class Store {
    get store() { reads++; return globalThis.structuredClone(data) }
    get(key, fallback) { return this.store[key] ?? fallback }
    set(key, value) { data[key] = globalThis.structuredClone(value) }
  }
  const handlers = {}
  const messages = []
  const menus = []
  const launches = []
  const win = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 1200, height: 900 }),
    webContents: { send: (...args) => messages.push(args) },
  }
  const mocks = {
    crypto: { randomUUID: () => globalThis.crypto.randomUUID() },
    './chrome-container': { openChromeContainer: (...args) => launches.push(args) },
    '../services/external-auth-cdp': {
      startExternalBrowserAuth: async (...args) => { launches.push(args); return { ok: true, pending: true } },
      completeExternalBrowserAuth,
    },
    'electron-store': Store,
    'node:fs/promises': { writeFile },
    electron: {
      nativeImage: {
        createFromBitmap: (bytes, size) => {
          assert.deepEqual(size, { width: 1, height: 5 })
          assert.deepEqual([...bytes.filter((_, i) => i % 4 === 0)], [1, 2, 3, 4, 5])
          return { toPNG: () => Buffer.from('full') }
        },
      },
      BrowserWindow: { fromWebContents: () => win },
      Menu: { buildFromTemplate: items => ({ popup: () => menus.push(items) }) },
      clipboard: { write: writeClipboard, writeText },
      ClipboardItem: class {
        constructor(items) { this.items = items }
        getType(type) { return this.items[type] }
      },
      dialog: { showMessageBoxSync: chooseLogin, showSaveDialog },
      ipcMain: { on() {}, handle: (name, fn) => { handlers[name] = fn } },
    },
    './extensions': { getExtensionsForContainer: () => ({ selectTab() {}, removeTab }) },
    './plugin-event-bus': { broadcastToRenderer() {}, pluginEventBus: { emit() {} } },
  }
  function load(file) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    })
    const exports = {}
    new Function('require', 'exports', outputText)(id => mocks[id] ?? {}, exports)
    return exports
  }
  mocks['../../shared/device-profiles'] = mocks['../../../shared/device-profiles'] = load('../../shared/device-profiles.ts')
  mocks['../../shared/google-login'] = mocks['../../../shared/google-login'] = load('../../shared/google-login.ts')
  mocks['../recording-links'] = {
    ...load('../services/recording-links.ts'),
    confirmRecordingImport: (_, data) => messages.push(['confirm', data.preset.name]),
  }
  const store = load('../services/store.ts')
  Object.assign(mocks, { '../services/store': store, './store': store, '../store': store })
  mocks['../utils/user-agent'] = load('../utils/user-agent.ts')
  mocks['./webview/proxy'] = load('../services/webview/proxy.ts')
  mocks['../extensions'] = mocks['./extensions']
  mocks['../plugin-event-bus'] = mocks['./plugin-event-bus']
  mocks['./webview/freeze'] = load('../services/webview/freeze.ts')
  mocks['./webview/sniffer'] = load('../services/webview/sniffer.ts')
  const glow = [], controls = new Map()
  mocks['./webview/agent-controls'] = { AgentControls: class {
    constructor(_win, onControl) { this.onControl = onControl }
    update(rect, control) { controls.set(this.onControl, { rect, control }) }
    hide() { controls.delete(this.onControl) }
    destroy() { controls.delete(this.onControl) }
  } }
  mocks['./agent-glow'] = { setAgentGlow: async (wc, active) => glow.push([wc, active]) }
  const pointer = []
  mocks['./agent-cursor'] = { setAgentPointer: async (wc, active, options) => pointer.push([wc, active, options]) }
  const views = load('../services/webview/tab-view.ts')
  mocks['./webview/tab-view'] = views
  mocks['../services/webview/events'] = mocks['./webview/events'] = load('../services/webview/events.ts')
  mocks['../services/webview-manager'] = load('../services/webview-manager.ts')
  mocks['../services/webview/element-picker'] = load('../services/webview/element-picker.ts')
  const { webviewManager: manager } = mocks['../services/webview-manager']
  load('./tab.ts').registerTabIpcHandlers()
  manager.setMainWindow(win)
  reads = 0
  function addView(id, overrides = {}) {
    const view = new views.WebviewTabView(id, {
      isDestroyed: () => false, getURL: () => 'https://example.test',
      isCurrentlyAudible: () => false, isBeingCaptured: () => false, isLoading: () => false,
      isDevToolsOpened: () => false, debugger: { isAttached: () => false }, ...overrides,
    }, win)
    view.setVisible(false)
    manager.views.set(id, { view, pageId: 'page', containerId: 'c', tabId: id, lastActiveAt: 0 })
  }
  function attachWindowHandler(id, sourceUrl, listeners = {}) {
    let handler
    addView(id, {
      getURL: () => sourceUrl,
      session: { on() {}, getStoragePath: () => '' },
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      on(name, fn) { listeners[name] = fn },
      setWindowOpenHandler(fn) { handler = fn },
    })
    messages.length = 0 // 忽略 addView 初始化时的可见性通知
    const { view } = manager.views.get(id)
    load('../services/webview/events.ts').setupEventForwarding(
      id, view, win, manager.views, new Map(), () => {}, () => false
    )
    return url => handler({ url, disposition: 'new-window', frameName: '123' })
  }
  return { userAgent: mocks['../utils/user-agent'], manager, data, messages, menus, addView, views, glow, pointer, controls, attachWindowHandler, launches, handlers, store, reads: () => reads, restore: handlers['tab:restore-all'] }
}

test('元素菜单复制 CSS 选择器或 HTML 文本，不创建截图预览', async () => {
  const copied = []
  const { addView, handlers } = createHarness({ writeText: text => copied.push(text) })
  const event = { sender: {} }
  for (const [copy, text] of [['selector', '#list'], ['html', '<div id="list"></div>']]) {
    addView(copy, {
      focus() {},
      executeJavaScriptInIsolatedWorld: async () => ({ copy, text }),
    })
    assert.deepEqual(await handlers['tab:share'](event, copy, 'select'), { copied: copy })
    await assert.rejects(handlers['tab:screenshot-preview'](event, 'save'), /截图已失效/)
  }
  assert.deepEqual(copied, ['#list', '<div id="list"></div>'])
})

test('页面分享分别预览可见区域和滚动容器，复制和另存为使用预览原图，取消不写入，打印使用系统对话框', async () => {
  const saved = []
  const copied = []
  let dialogs = 0
  let canceled = false
  const { addView, handlers } = createHarness({
    showSaveDialog: async () => { dialogs++; return { canceled, filePath: 'page.png' } },
    writeFile: async (path, bytes) => saved.push([path, bytes.toString()]),
    writeClipboard: async ([item]) => {
      const image = await item.getType('image/png')
      assert.equal(image.type, 'image/png')
      copied.push(await image.text())
    },
  })
  let printed = false
  const rect = { x: 20, y: 10, width: 1, height: 3 }
  let offset = 0
  let restored = false
  addView('page', {
    focus() {},
    getZoomFactor: () => 1,
    async executeJavaScriptInIsolatedWorld(id, [{ code }]) {
      assert.ok(id > 0)
      if (code.includes('new Promise')) return { ...rect, scrollWidth: 1, scrollHeight: 4 }
      if (code.includes('.waitForHeight(')) return 5
      if (code.includes('.stop()')) { restored = true; return }
      const [, x, y] = code.match(/\.move\((\d+),\s*(\d+)\)/)
      offset = Math.min(2, Number(y))
      return { x: Number(x), y: offset }
    },
    async capturePage(clip) {
      if (!clip) return { toPNG: () => Buffer.from('visible') }
      assert.deepEqual(clip, rect)
      return {
        getSize: () => rect,
        toBitmap: () => Buffer.from([1, 2, 3].flatMap(i => [i + offset, 0, 0, 255])),
      }
    },
    print(options, done) { printed = !options.silent; done(false, 'Print job canceled') },
  })
  const event = { sender: {} }
  const share = action => handlers['tab:share'](event, 'page', action)
  const preview = action => handlers['tab:screenshot-preview'](event, action)
  for (const [action, expected] of [['screenshot', 'visible'], ['element', 'full']]) {
    const before = dialogs
    assert.equal(await share(action), 'data:image/png;base64,' + Buffer.from(expected).toString('base64'))
    assert.equal(dialogs, before)
    canceled = true
    await preview('save')
    await preview('copy')
    canceled = false
    await preview('save')
    await preview('discard')
    await assert.rejects(preview('copy'), /截图已失效/)
  }
  assert.equal(await share('print'), undefined)
  assert.equal(printed, true)
  assert.equal(restored, true)
  assert.deepEqual(copied, ['visible', 'full'])
  assert.deepEqual(saved, [['page.png', 'visible'], ['page.png', 'full']])
})

test('接管时直接挂载常驻指针，导航和切回时带回参数，接手后移除', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { manager, attachWindowHandler, pointer } = createHarness()
  const listeners = {}
  attachWindowHandler('a', 'https://example.test/', listeners)
  const options = { humanize: true, cursorSpeed: 1.5, idleMotion: false }
  manager.updateMultiBounds([{ tabId: 'a', rect: { x: 0, y: 0, width: 640, height: 480 } }])
  manager.setAgentActive('a', true, () => {}, options)
  t.mock.timers.tick(60000)
  assert.deepEqual(pointer, [[manager.getWebContents('a'), true, options]])
  listeners['dom-ready']()
  manager.setViewVisible('a', false)
  manager.setViewVisible('a', true)
  manager.setAgentActive('a', false, () => {}, options)
  listeners['dom-ready']()
  assert.deepEqual(pointer.map(([, on]) => on), [true, true, false, true, false])
  assert.ok(pointer.filter(([, on]) => on).every(([, , value]) => value === options))
})

test('页内控制条按标签布局定位，接管时保留，切走、弹窗遮挡或取消时收起', () => {
  for (const mode of ['webview', 'browsercontent']) {
    const { manager, addView, controls } = createHarness()
    manager.tabImplementation = mode
    const onControl = () => {}
    const rect = { x: 60, y: 50, width: 660, height: 480 }
    manager.setAgentActive('a', true, onControl)
    addView('a')
    addView('b')
    assert.equal(controls.size, 0)
    const show = tabId => manager.updateMultiBounds([{ tabId, rect }])
    show('a')
    assert.deepEqual(controls.get(onControl), { rect, control: 'agent' })
    manager.setAgentActive('a', false, onControl)
    assert.equal(controls.get(onControl).control, 'user')
    manager.setOverlayVisible(false)
    assert.equal(controls.size, 0)
    manager.setOverlayVisible(true)
    assert.equal(controls.get(onControl).control, 'user')
    show('b')
    assert.equal(controls.size, 0)
    rect.x += 80
    show('a')
    assert.deepEqual(controls.get(onControl), { rect, control: 'user' })
    manager.setAgentActive('a', false)
    assert.equal(controls.size, 0)
  }
})

test('已打开页面显式接管后持续显示流光和控制条，用户接手、交还与停止立即同步', t => {
  const { manager, attachWindowHandler, glow, controls } = createHarness()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const listeners = {}
  attachWindowHandler('existing', 'https://example.test/', listeners)
  const rect = { x: 0, y: 0, width: 640, height: 480 }
  manager.updateMultiBounds([{ tabId: 'existing', rect }])
  assert.deepEqual(glow, [])
  const control = () => {}
  manager.setAgentActive('existing', true, control)
  t.mock.timers.tick(60000)
  assert.deepEqual(glow.map(([, active]) => active), [true])
  assert.equal(controls.get(control).control, 'agent')
  listeners['dom-ready']()
  manager.setAgentActive('existing', false, control)
  assert.equal(controls.get(control).control, 'user')
  manager.setAgentActive('existing', true, control)
  manager.setAgentActive('existing', false)
  assert.equal(controls.size, 0)
  assert.deepEqual(glow.map(([, active]) => active), [true, true, false, true, false])
  assert.ok(glow.every(([target]) => target === manager.getWebContents('existing')))
})

test('流光只跟随可见的 Agent 页面，导航后恢复，接管、隐藏与停止时移除', () => {
  const { manager, attachWindowHandler, glow } = createHarness()
  const listeners = {}
  attachWindowHandler('agent', 'https://example.test/', listeners)
  attachWindowHandler('other', 'https://other.test/')
  const wc = manager.getWebContents('agent')
  const show = tabId => manager.updateMultiBounds([{ tabId, rect: { x: 0, y: 0, width: 640, height: 480 } }])
  manager.setAgentActive('agent', true)
  show('other')
  assert.deepEqual(glow, [])
  show('agent')
  show('agent')
  assert.deepEqual(glow, [[wc, true]])
  listeners['dom-ready']()
  manager.setAgentActive('agent', false)
  listeners['dom-ready']()
  manager.setAgentActive('agent', true)
  show('other')
  listeners['dom-ready']()
  show('agent')
  manager.setAgentActive('agent', false)
  assert.deepEqual(glow.map(([, on]) => on), [true, true, false, true, false, true, false])
  assert.ok(glow.every(([target]) => target === wc))
})

test('Chrome 容器只在显式打开时启动，恢复和分屏布局不会创建内置视图', () => {
  const { data, handlers, store, launches, manager, restore } = createHarness()
  const container = store.createContainer({ name: 'test', type: 'chrome', order: 1 })
  assert.equal(store.getContainerById(container.id).type, 'chrome')
  data.pages[0].containerId = container.id
  const tab = handlers['tab:create']({}, 'page', 'https://example.test/path?a=1')
  const direct = handlers['tab:create']({}, null, 'https://other.test/', container.id)
  assert.equal(tab.opensInChrome, true)
  assert.equal(direct.opensInChrome, true)
  assert.ok(handlers['tab:list']({}).every(t => t.opensInChrome))
  assert.deepEqual(launches, [])
  handlers['tab:switch']({}, tab.id)
  assert.deepEqual(launches, [[container.id, tab.url]])
  restore()
  manager.updateMultiBounds([{ tabId: tab.id, rect: { x: 0, y: 0, width: 300, height: 200 } }])
  assert.equal(launches.length, 1)
  assert.equal(manager.getWebContents(tab.id), null)
  handlers['tab:switch']({}, direct.id)
  handlers['tab:switch']({}, tab.id)
  assert.deepEqual(launches.slice(1), [[container.id, direct.url], [container.id, tab.url]])
})

test('Chrome 启动参数按容器隔离，URL 单独传参，不允许命令行选项或越界路径', () => {
  const source = readFileSync(new URL('../services/chrome-container.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const calls = [], errors = []
  const mocks = {
    'node:path': path, 'node:fs': { existsSync: () => true, mkdirSync() {} },
    'node:child_process': { spawn(...args) { calls.push(args); return { once() {}, unref() {} } } },
    electron: { app: { getPath: () => 'profile dir' }, dialog: { showErrorBox: message => errors.push(message) } },
    './browser-executable': { executableCandidates: () => ['Google Chrome'] }
  }
  const service = {}
  new Function('require', 'exports', outputText)(id => mocks[id], service)
  const url = 'https://example.test/?x=1&y=2#top'
  for (const id of ['one', 'one', 'two']) service.openChromeContainer(id, url)
  assert.equal(calls[0][1][0], '--user-data-dir=' + path.join('profile dir', 'chrome-containers', 'container-one'))
  assert.deepEqual(calls[0], calls[1])
  assert.notEqual(calls[0][1][0], calls[2][1][0])
  assert.equal(calls[0][1].at(-1), url)
  assert.equal(calls[0][2].shell, false)
  assert.equal(calls[0][1].some(arg => arg.includes('remote-debugging')), false)
  service.openChromeContainer('../bad', url)
  service.openChromeContainer('one', '--user-data-dir=bad')
  service.openChromeContainer('one', 'file:///tmp/test')
  assert.equal(errors.length, 3)
  assert.equal(calls.length, 3)
})

test('重新绑定页面后不向旧 Chrome 配置发送网址，删除容器后不再启动', () => {
  const { data, handlers, launches } = createHarness()
  data.containers[0].type = 'chrome'
  const tab = handlers['tab:create']({}, 'page')
  data.containers.push({ id: 'next', type: 'chrome' })
  data.pages[0].containerId = 'next'
  handlers['tab:switch']({}, tab.id)
  handlers['tab:navigate']({}, tab.id, 'https://other.test/')
  data.containers.pop()
  handlers['tab:switch']({}, tab.id)
  assert.deepEqual(launches, [['next', tab.url], ['next', 'https://other.test/']])
})

test('登录导航前选择 Chrome 或取消都会阻止主框架，选择内置则保留原请求', () => {
  const handler = 'https://site.test/__/auth/handler?authType=signInViaRedirect&providerId=google.com'
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=test'
  for (const [source, target, event, choice] of [
    ['https://site.test/auth/signin', handler, 'will-navigate', 0],
    [handler, google, 'will-redirect', 0],
    [handler, google, 'will-navigate', 2],
    ['https://example.test/', google, 'will-navigate', 1],
  ]) {
    const { attachWindowHandler, messages } = createHarness({ chooseLogin: () => choice })
    const listeners = {}
    attachWindowHandler('site', source, listeners)
    let blocked = false
    listeners[event]({ isMainFrame: true, preventDefault() { blocked = true } }, target)
    assert.equal(blocked, choice !== 1)
    assert.deepEqual(messages, choice === 0 ? [['on:tab:chrome-login', 'site']] : [])
  }
})

test('每次登录仅询问一次，子框架和无关网站不询问浏览器', () => {
  let prompts = 0
  const { attachWindowHandler, messages } = createHarness({ chooseLogin: () => { prompts++; return 1 } })
  const listeners = {}
  const target = 'https://accounts.google.com/o/oauth2/v2/auth'
  const main = { isMainFrame: true, preventDefault: () => assert.fail('should continue') }
  attachWindowHandler('other', 'https://example.test/', listeners)
  listeners['will-navigate'](main, target)
  assert.equal(prompts, 1)
  attachWindowHandler('site', 'https://site.test/auth/signin', listeners)
  listeners['will-redirect']({ ...main, isMainFrame: false }, target)
  listeners['will-navigate'](main, 'https://accounts.google.com.example.test/')
  assert.equal(prompts, 1)
  listeners['will-navigate'](main, 'https://site.test/__/auth/handler?authType=signInViaRedirect&providerId=google.com')
  listeners['will-redirect'](main, target)
  listeners['will-redirect'](main, 'https://accounts.google.com/v3/signin/identifier')
  assert.equal(prompts, 2)
  assert.deepEqual(messages, [])
})

function createLoginChild(url) {
  const webContents = Object.assign(new EventEmitter(), {
    getURL: () => url,
    setWindowOpenHandler(handler) { this.open = handler },
  })
  return Object.assign(new EventEmitter(), {
    webContents, closed: false, visible: false,
    isDestroyed() { return this.closed },
    show() { this.visible = true },
    focus() {},
    destroy() { this.closed = true; this.emit('closed') },
  })
}

test('内置页面 Google 登录弹窗使用原生子窗口并保留原会话，不创建标签', () => {
  const { attachWindowHandler, messages, manager, handlers } = createHarness({ chooseLogin: () => 1 })
  const listeners = {}
  const open = attachWindowHandler('site', 'https://site.test/auth/signin', listeners)
  const url = 'https://accounts.google.com/o/oauth2/v2/auth'
  const result = open(url)
  assert.equal(result.action, 'allow')
  const prefs = result.overrideBrowserWindowOptions.webPreferences
  assert.equal(prefs.session, manager.getWebContents('site').session)
  assert.equal(prefs.nodeIntegration, false)
  const child = createLoginChild(url)
  listeners['did-create-window'](child, { url })
  child.webContents.emit('did-navigate', {}, url)
  assert.equal(handlers['tab:choose-google-login']({}, 'site'), 'continue')
  assert.equal(child.closed, false)
  assert.deepEqual(open(url), { action: 'deny' })
  child.destroy()
  assert.deepEqual(messages, [
    ['on:tab:google-login-window', 'site', true],
    ['on:tab:google-login-window', 'site', false],
  ])
  assert.equal(open(url).action, 'allow')
})

test('取消登录不创建子窗口，拦截网站回退且不关闭来源标签', () => {
  let prompts = 0
  const { attachWindowHandler, messages, manager } = createHarness({ chooseLogin: () => { prompts++; return 2 } })
  const listeners = {}
  const open = attachWindowHandler('a', 'https://site.test/', listeners)
  const url = 'https://accounts.google.com/signin'
  assert.deepEqual(open(url), { action: 'deny' })
  let blocked = false
  listeners['will-navigate']({ isMainFrame: true, preventDefault() { blocked = true } }, url)
  assert.equal(blocked, true)
  assert.equal(prompts, 1)
  assert.deepEqual(messages, [])
  assert.equal(manager.getViewInfo('a').url, 'https://site.test/')
})

test('Chrome 接管后不创建内置窗口、不跟随延迟回退、同步时也不重放原页面', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let prompts = 0
  const { attachWindowHandler, handlers, messages, manager, launches } = createHarness({
    chooseLogin: () => { prompts++; return 0 },
  })
  const listeners = {}
  const source = 'https://site.test/signin'
  const open = attachWindowHandler('a', source, listeners)
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=test'
  assert.deepEqual(open(google), { action: 'deny' })
  t.mock.timers.tick(60_000)
  let blocked = 0
  const main = { isMainFrame: true, preventDefault() { blocked++ } }
  listeners['will-navigate'](main, 'https://site.test/__/auth/handler?providerId=google.com&authType=signInViaRedirect')
  listeners['will-redirect'](main, google)
  listeners['will-navigate'](main, 'https://site.test/login/fallback')
  open('https://site.test/another-login')
  assert.equal(blocked, 3)
  assert.equal(prompts, 1)
  assert.deepEqual(messages, [['on:tab:chrome-login', 'a']])
  const sync = handlers['tab:sync-external-auth']
  assert.equal((await sync({}, 'a', 'chrome', 'start')).pending, true)
  assert.equal(launches.length, 1)
  assert.equal(launches[0][1], google)
  assert.equal(launches[0][4], source)
  assert.equal((await sync({}, 'a', 'chrome', 'complete')).ok, true)
  assert.equal(manager.getViewInfo('a').url, source)
  open(google)
  assert.equal(prompts, 2)
})

test('Firebase 弹窗选 Chrome 时从发起站点启动，关闭同步提示后可重新选择', async () => {
  let prompts = 0
  const { attachWindowHandler, handlers, launches, messages } = createHarness({ chooseLogin: () => prompts++ })
  const source = 'https://business.test/login'
  const popup = 'https://auth.test/__/auth/handler?authType=signInViaPopup&providerId=google.com'
  const open = attachWindowHandler('a', source)
  assert.equal(open(popup).action, 'deny')
  assert.deepEqual(messages, [['on:tab:chrome-login', 'a']])
  await handlers['tab:sync-external-auth']({}, 'a', 'chrome', 'start')
  assert.equal(launches[0][1], source)
  handlers['tab:dismiss-google-login']({}, 'a')
  assert.equal(open(popup).action, 'allow')
  assert.equal(prompts, 2)
})

test('Midjourney 同步成功后从站内中转页或原页回到登录发起地址，只发送一次 GET', async () => {
  const { attachWindowHandler, handlers, manager } = createHarness({ chooseLogin: () => 0 })
  const source = 'https://www.midjourney.com/explore?tab=top'
  const sync = handlers['tab:sync-external-auth']
  for (const current of ['https://www.midjourney.com/auth/redirect', source]) {
    const open = attachWindowHandler('mj', source)
    open('https://www.midjourney.com/__/auth/handler?providerId=google.com&authType=signInViaPopup')
    const wc = manager.getWebContents('mj')
    const loads = []
    wc.getURL = () => current
    wc.isLoadingMainFrame = () => false
    wc.loadURL = async (...args) => {
      assert.equal(manager.getGoogleLogin('mj'), undefined)
      loads.push(args)
    }
    await sync({}, 'mj', 'chrome', 'start')
    assert.deepEqual(loads, [])
    assert.equal((await sync({}, 'mj', 'chrome', 'complete')).ok, true)
    assert.deepEqual(loads, [[source]])
  }
})

test('外部同步失败、取消或已离开登录页面时不抢回原标签', async () => {
  for (const scenario of ['failed', 'cancelled', 'navigating', 'changed', 'other-origin', 'other-path']) {
    const { attachWindowHandler, handlers, manager } = createHarness({
      chooseLogin: () => 0,
      completeExternalBrowserAuth: async () => ({ ok: scenario !== 'failed' }),
    })
    const open = attachWindowHandler('mj', 'https://www.midjourney.com/home')
    open('https://www.midjourney.com/__/auth/handler?providerId=google.com&authType=signInViaPopup')
    const wc = manager.getWebContents('mj')
    const loads = []
    wc.loadURL = async url => loads.push(url)
    wc.isLoadingMainFrame = () => scenario === 'navigating'
    if (scenario === 'other-origin') wc.getURL = () => 'https://example.com/auth/redirect'
    if (scenario === 'other-path') wc.getURL = () => 'https://www.midjourney.com/settings'
    const result = handlers['tab:sync-external-auth']({}, 'mj', 'chrome', 'complete')
    if (scenario === 'cancelled') handlers['tab:dismiss-google-login']({}, 'mj')
    if (scenario === 'changed') wc.getURL = () => 'https://www.midjourney.com/explore'
    await result
    assert.deepEqual(loads, [], scenario)
  }
})

test('Midjourney 弹窗后即使原页很晚才进入 Google 登录，也只保留原页', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { attachWindowHandler, messages } = createHarness()
  const listeners = {}
  const open = attachWindowHandler('mj', 'https://www.midjourney.com/auth/signin', listeners)
  const handler = 'https://www.midjourney.com/__/auth/handler?providerId=google.com&authType='
  const url = handler + 'signInViaPopup'
  assert.equal(open(url).action, 'allow')
  const child = createLoginChild(url)
  listeners['did-create-window'](child, { url })
  t.mock.timers.tick(60_000)
  assert.equal(child.closed, false)
  assert.deepEqual(messages, [])
  const main = { isMainFrame: true, preventDefault: () => assert.fail('原页登录应继续') }
  listeners['will-navigate'](main, handler + 'signInViaRedirect')
  assert.equal(child.closed, true)
  listeners['will-redirect'](main, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.deepEqual(open(url), { action: 'deny' })
  assert.deepEqual(messages, [])
})

test('原页开始 Google 登录后拒绝新登录窗口，子框架和其他标签互不影响', () => {
  const { attachWindowHandler, messages } = createHarness()
  const a = {}, b = {}
  const openA = attachWindowHandler('a', 'https://example.test/', a)
  const openB = attachWindowHandler('b', 'https://other.test/', b)
  const google = 'https://accounts.google.com/o/oauth2/v2/auth'
  const popup = 'https://auth.example.test/__/auth/handler?authType=signInViaPopup&providerId=google.com'
  const main = { isMainFrame: true, preventDefault: () => assert.fail('应继续登录') }
  a['will-navigate'](main, popup.replace('signInViaPopup', 'signInViaRedirect'))
  b['will-redirect']({ ...main, isMainFrame: false }, google)
  assert.deepEqual(openA(popup), { action: 'deny' })
  assert.equal(openB(google).action, 'allow')
  b['will-redirect'](main, 'https://accounts.google.cn/signin')
  assert.deepEqual(openB(google), { action: 'deny' })
  assert.deepEqual(messages, [])
})

test('只有当前主框架的 Google 加载失败页也能显示登录选择', () => {
  const { attachWindowHandler, messages } = createHarness()
  const listeners = {}
  const google = 'https://accounts.google.com/signin'
  attachWindowHandler('a', google, listeners)
  listeners['did-navigate-in-page']({}, google, false)
  listeners['did-fail-load']({}, -3, 'ERR_ABORTED', google, true)
  listeners['did-fail-load']({}, -2, 'ERR_FAILED', google, false)
  assert.deepEqual(messages, [])
  listeners['did-fail-load']({}, -2, 'ERR_FAILED', google, true)
  assert.deepEqual(messages[0], ['on:tab:url-updated', 'a', google])
})

test('Google 登录页可通过原生对话框选择 Chrome、原页或取消', () => {
  for (const [index, expected] of ['chrome', 'continue', 'cancel'].entries()) {
    const { handlers, attachWindowHandler } = createHarness({ chooseLogin: (win, options) => {
      assert.equal(options.title, 'Google 登录')
      assert.equal(options.cancelId, 2)
      return index
    } })
    attachWindowHandler('login', 'https://accounts.google.com/signin')
    assert.equal(handlers['tab:choose-google-login']({}, 'login'), expected)
    attachWindowHandler('other', 'https://accounts.google.com.example.test/')
    assert.equal(handlers['tab:choose-google-login']({}, 'other'), null)
  }
})

test('同源登录弹窗只交给原生窗口一次', () => {
  const { attachWindowHandler, messages } = createHarness()
  const open = attachWindowHandler('a', 'https://site.test/auth/signin')
  const popup = 'https://site.test/__/auth/handler?authType=signInViaPopup&providerId=google.com'
  assert.equal(open(popup).action, 'allow')
  assert.deepEqual(messages, [])
})

test('正常新窗口和其他站点的登录弹窗仍各转发一次', () => {
  const { attachWindowHandler, messages } = createHarness()
  for (const [id, origin, path] of [
    ['a', 'https://site.test', '/gallery'],
    ['b', 'https://example.test', '/__/auth/handler?authType=signInViaPopup&providerId=google.com'],
  ]) {
    const open = attachWindowHandler(id, origin)
    assert.equal(open(origin + path).action, id === 'a' ? 'deny' : 'allow')
    assert.deepEqual(messages.splice(0), id === 'a' ? [['on:tab:open-url', 'page', origin + path, origin]] : [])
  }
})

test('批量恢复只读一次配置，保留顺序、容器与两种 URL 策略', () => {
  const { data, manager, restore, reads } = createHarness()
  data.tabs = [
    { id: 'b', pageId: 'page', order: 1, originUrl: 'https://origin.test', url: 'https://last.test' },
    { id: 'a', pageId: 'page', order: 0 },
    { id: 'c', pageId: '', order: 2, url: 'https://external.test', originUrl: 'https://external.test' },
    { id: 'd', pageId: 'missing', order: 3 },
  ]
  assert.deepEqual(restore(), ['a', 'b', 'c', 'd'])
  assert.deepEqual([...manager.pendingViews.keys()], ['a', 'b', 'c'])
  assert.equal(manager.pendingViews.get('a').url, 'https://home.test')
  assert.equal(manager.pendingViews.get('b').url, 'https://origin.test')
  assert.equal(manager.pendingViews.get('b').containerId, 'c')
  assert.equal(manager.pendingViews.get('c').containerId, '')
  data.restoreLastUrl = true
  restore()
  assert.equal(manager.pendingViews.get('b').url, 'https://last.test')
  assert.equal(reads(), 2)
})

test('激活只读一次配置，配置修改与临时代理覆盖立即生效', () => {
  const { manager, data, messages, addView, reads } = createHarness()
  addView('a')
  function activate() {
    manager.switchView('a')
    return messages.findLast(([channel]) => channel === 'on:tab:proxy-info')[2]
  }
  assert.equal(activate().proxyId, 'group')
  data.containers[0].proxyId = 'container'
  assert.equal(activate().proxyId, 'container')
  data.pages[0].proxyId = 'page'
  assert.equal(activate().proxyId, 'page')
  manager.tabProxyOverride.set('a', 'override')
  assert.equal(activate().isOverride, true)
  manager.tabProxyOverride.set('a', 'missing')
  assert.equal(activate().proxyId, 'page')
  assert.equal(reads(), 5)
})

test('只向变化的视图发送布局，覆盖单页、分屏、切回和内部页', () => {
  const { manager, messages, addView } = createHarness()
  for (const id of ['a', 'b', 'c']) addView(id)
  const rect = { x: 10, y: 20, width: 800, height: 600 }
  manager.switchView('a')
  messages.length = 0
  manager.updateBounds(rect)
  manager.setOverlayVisible(true)
  manager.updateBounds({ ...rect })
  assert.deepEqual(messages.map(([, p]) => p.tabId), ['a', 'a'])
  messages.length = 0
  manager.updateMultiBounds([{ tabId: 'a', rect }, { tabId: 'b', rect }])
  assert.deepEqual(messages.map(([, p]) => p.tabId), ['b', 'b'])
  manager.switchView('b')
  messages.length = 0
  manager.updateBounds(rect)
  assert.deepEqual(messages.map(([, p]) => p.tabId), ['a', 'a'])
  assert.equal(messages[0][1].visible, false)
  assert.equal(messages[1][1].bounds.width, 0)
  messages.length = 0
  manager.switchView('')
  assert.deepEqual(messages.map(([, p]) => p.tabId), ['b', 'b'])
})

test('原生视图在分屏遮挡、恢复、切换时保留正确的可见性', () => {
  const { manager, views } = createHarness()
  manager.tabImplementation = 'browsercontent'
  const calls = []
  const win = { contentView: { addChildView() {} } }
  for (const id of ['a', 'b', 'c']) {
    const view = new views.BrowserContentTabView(id, {
      webContents: { isDestroyed: () => false },
      setVisible: value => calls.push([id, value]),
      setBounds: rect => calls.push([id, rect.width]),
    }, win)
    manager.views.set(id, { view, pageId: 'page', containerId: 'c', tabId: id })
  }
  const rect = { x: 0, y: 0, width: 400, height: 300 }
  manager.updateMultiBounds([{ tabId: 'a', rect }, { tabId: 'b', rect }])
  calls.length = 0
  manager.setOverlayVisible(false)
  manager.setOverlayVisible(false)
  manager.setOverlayVisible(true)
  assert.deepEqual(calls, [['a', false], ['b', false], ['a', true], ['b', true]])
  calls.length = 0
  manager.switchView('b')
  manager.updateBounds(rect)
  manager.switchView('c')
  manager.updateBounds(rect)
  assert.deepEqual(calls, [['a', false], ['a', 0], ['c', 400], ['c', true], ['b', false], ['b', 0]])
})

test('工作区预览只绘制已加载页，合并重复请求，截完恢复隐藏，不激活后台标签', async () => {
  const { manager, handlers, addView, messages } = createHarness()
  let captures = 0
  addView('agent', {
    capturePage: async () => {
      captures++
      return {
        isEmpty: () => false, getSize: () => ({ width: 1920, height: 1080 }),
        resize: ({ width }) => ({ toJPEG: () => globalThis.Buffer.from(String(width)) })
      }
    }
  })
  manager.setAgentActive('agent', true)
  manager.pendingViews.set('pending', { url: 'https://example.test' })
  manager.frozenTabUrls.set('frozen', { url: 'https://example.test' })
  messages.length = 0
  const [result, image] = await Promise.all([
    handlers['tab:capture'](null, ['agent', 'agent', 'pending', 'frozen']),
    manager.capturePreview('agent')
  ])
  assert.equal(captures, 1)
  assert.ok(image)
  assert.match(result.agent, /^data:image\/jpeg;base64,/)
  assert.equal(result.pending, null)
  assert.equal(result.frozen, null)
  assert.ok(manager.pendingViews.has('pending') && manager.frozenTabUrls.has('frozen'))
  assert.equal(manager.activeTabId, null)
  assert.equal(manager.views.get('agent').lastActiveAt, 0)
  const changes = messages.filter(([channel]) => channel === 'on:tab-webview:set-visible')
  assert.equal(changes[0][1].preview, true)
  assert.equal(changes.at(-1)[1].visible, false)
  assert.ok(!changes.at(-1)[1].preview)
})

test('仅工作区预览后台加载待恢复的网页，不触发外部 Chrome、冻结或其它标签', async () => {
  const { manager, handlers } = createHarness()
  const started = []
  manager.createView = id => started.push(id)
  for (const id of ['bg', 'other', 'chrome']) {
    manager.registerPendingView(id, '', '', 'https://example.test', undefined, id === 'chrome')
  }
  manager.frozenTabUrls.set('frozen', { url: 'https://example.test' })
  const ids = ['bg', 'chrome', 'frozen']
  await handlers['tab:capture'](null, ids)
  assert.deepEqual(started, [])
  const result = await handlers['tab:capture'](null, ids, true)
  assert.deepEqual(started, ['bg'])
  assert.deepEqual(result, { bg: null, chrome: null, frozen: null })
  assert.ok(manager.frozenTabUrls.has('frozen'))
  assert.ok(manager.pendingViews.has('chrome') && manager.pendingViews.has('other'))
  assert.equal(manager.activeTabId, null)
})

test('后台原生预览结束或失败后还原布局，期间切换标签不会被旧预览遮挡', async () => {
  const { manager, views } = createHarness()
  manager.tabImplementation = 'browsercontent'
  const calls = []
  const view = new views.BrowserContentTabView('bg', {
    webContents: { isDestroyed: () => false, capturePage: async () => { throw Error('no frame') } },
    setBorderRadius: radius => calls.push(radius),
    setVisible: visible => calls.push(visible),
    setBounds: bounds => calls.push(bounds)
  }, { contentView: { addChildView() {} } })
  const hidden = { x: 0, y: 0, width: 1280, height: 800 }
  view.setBounds(hidden)
  view.setVisible(false)
  manager.views.set('bg', { view, tabId: 'bg' })
  calls.length = 0
  assert.equal((await manager.captureTabs(['bg'])).get('bg'), null)
  assert.deepEqual(calls, [{ ...hidden, x: -1279, y: -799 }, 12, true, false, 0, hidden])
  const pending = manager.captureTabs(['bg'])
  const rect = { x: 30, y: 40, width: 640, height: 400 }
  manager.updateMultiBounds([{ tabId: 'bg', rect }])
  await pending
  assert.deepEqual(calls.slice(-2), [rect, true])
  assert.ok(view.isVisible())
})

test('仅用于桌面 UA 的调试连接不阻止后台页休眠，接管调试后保持唤醒', () => {
  const { manager, addView, userAgent } = createHarness()
  for (const id of ['ua', 'cdp']) {
    addView(id, { debugger: { isAttached: () => true } })
    userAgent.uaDebuggers.add(manager.getWebContents(id).debugger)
  }
  assert.equal(manager.claimUserAgentDebugger(manager.getWebContents('cdp')), true)
  manager.setFreezeMinutes(1)
  try {
    manager.checkFreeze()
    assert.deepEqual([...manager.frozenTabUrls.keys()], ['ua'])
  } finally { manager.setFreezeMinutes(0) }
})

test('视频右键在所属框架打开和退出画中画，尊重站点限制', async () => {
  const { attachWindowHandler, menus, manager } = createHarness()
  const listeners = {}
  attachWindowHandler('video', 'https://example.test/', listeners)
  const calls = []
  const video = { requestPictureInPicture: async () => { calls.push('enter') } }
  const document = {
    querySelector: () => null, // 系统菜单打开时可能丢失 :hover
    querySelectorAll: () => [video],
    pictureInPictureElement: null,
    exitPictureInPicture: async () => { calls.push('exit') }
  }
  const top = {}
  manager.getWebContents('video').mainFrame = top
  const frame = {
    isDestroyed: () => false,
    top,
    executeJavaScript: async (script, gesture) => {
      assert.equal(gesture, true)
      return new Function('document', 'return ' + script)(document)
    }
  }
  const show = (mediaFlags) => listeners['context-menu']({}, { mediaType: 'video', mediaFlags, frame })
  show({ canShowPictureInPicture: false })
  assert.equal(menus.length, 0)
  show({ canShowPictureInPicture: true })
  assert.equal(menus[0]?.[0].label, '画中画播放')
  await menus[0][0].click()
  document.querySelectorAll = () => [video, {}]
  await menus[0][0].click()
  document.querySelector = selector => selector === 'video:hover' ? video : null
  await menus[0][0].click()
  document.pictureInPictureElement = video
  show({ isShowingPictureInPicture: true })
  assert.equal(menus[1][0].label, '退出画中画')
  await menus[1][0].click()
  assert.deepEqual(calls, ['enter', 'enter', 'exit'])
})

test('静音画中画保护嵌入视频，退出后恢复冻结，检查期间切回的标签保留', async () => {
  const { manager, attachWindowHandler } = createHarness()
  const listeners = {}
  attachWindowHandler('video', 'https://example.test/', listeners)
  let active = true
  const wc = manager.getWebContents('video')
  wc.mainFrame = { framesInSubtree: [
    { executeJavaScript: async () => false },
    { executeJavaScript: async script => new Function('document', 'return ' + script)({
      pictureInPictureElement: active ? {} : null
    }) }
  ] }
  listeners['media-started-playing']?.()
  manager.setFreezeMinutes(1)
  try {
    await manager.checkFreeze()
    assert.equal(manager.isFrozen('video'), false)
    active = false
    const pending = manager.checkFreeze()
    manager.switchView('video')
    await pending
    assert.equal(manager.isFrozen('video'), false)
    manager.switchView('')
    manager.views.get('video').lastActiveAt = 0
    await manager.checkFreeze()
    assert.equal(manager.isFrozen('video'), true)
  } finally { manager.setFreezeMinutes(0) }
})

test('分屏、音频、捕获、加载与调试中的网页不冻结，离开分屏后重新计时', () => {
  const { manager, addView } = createHarness()
  for (const id of ['a', 'b', 'idle']) addView(id)
  for (const name of ['isCurrentlyAudible', 'isBeingCaptured', 'isLoading', 'isDevToolsOpened']) {
    addView(name, { [name]: () => true })
  }
  addView('debugger', { debugger: { isAttached: () => true } })
  const rect = { x: 0, y: 0, width: 400, height: 300 }
  manager.updateMultiBounds([{ tabId: 'a', rect }, { tabId: 'b', rect }])
  manager.setOverlayVisible(false)
  manager.views.get('b').lastActiveAt = 0
  manager.setFreezeMinutes(1)
  try {
    manager.checkFreeze()
    assert.deepEqual([...manager.frozenTabUrls.keys()], ['idle'])
    manager.switchView('a')
    manager.updateBounds(rect)
    manager.checkFreeze()
    assert.ok(manager.views.has('b'))
  } finally { manager.setFreezeMinutes(0) }
})

test('同批过期的后台页分批释放，重新激活的网页保留，禁用后取消调度', () => {
  const { manager, addView } = createHarness()
  for (let i = 0; i < 20; i++) addView(String(i))
  manager.checkFreeze()
  assert.equal(manager.views.size, 20)
  manager.setFreezeMinutes(1)
  try {
    manager.checkFreeze()
    assert.equal(manager.frozenTabUrls.size, 4)
    manager.switchView('5')
    manager.checkFreeze()
    assert.equal(manager.frozenTabUrls.size, 8)
    assert.ok(manager.views.has('5'))
  } finally { manager.setFreezeMinutes(0) }
  assert.equal(manager.freezeTimer, null)
})

test('冻结清理导航和最后一个会话监听，恢复时保留独立容器', () => {
  const { manager, addView } = createHarness()
  const listeners = []
  const session = { webRequest: { onCompleted: fn => listeners.push(fn) } }
  for (const id of ['a', 'b']) {
    addView(id, { session })
    manager.toggleSniffer(id, true)
  }
  manager.toggleSniffer('a', false)
  assert.equal(listeners.length, 1)
  manager.destroyView('a')
  manager.views.get('b').pageId = ''
  manager.navigationRequests.set('b', 1)
  manager.setFreezeMinutes(1)
  try {
    manager.checkFreeze()
    assert.equal(listeners.at(-1), null)
    assert.equal(manager.navigationRequests.size, 0)
    assert.equal(manager.freezeTimer, null)
    let restored
    manager.createView = (...args) => { restored = args }
    manager.ensureWebContentsForTab('b')
    assert.equal(restored[3], 'c')
  } finally { manager.setFreezeMinutes(0) }
})

test('关闭待加载标签立即释放等待者，销毁窗口清空所有挂起状态', async () => {
  const { manager } = createHarness()
  manager.registerPendingView('pending', '', 'c', 'https://example.test')
  manager.frozenTabUrls.set('frozen', {})
  manager.tabProxyOverride.set('frozen', 'override')
  manager.navigationRequests.set('pending', 1)
  manager.activeTabId = 'pending'
  const pending = manager.waitForWebContents('pending', 80).catch(e => e.message)
  manager.destroyView('pending')
  const waiters = manager.webContentsWaiters.size
  manager.registerPendingView('pending2', '', 'c', 'https://example.test')
  manager.destroyAll()
  assert.equal(waiters, 0)
  assert.match(await pending, /closed/)
  assert.equal(manager.activeTabId, null)
  for (const state of ['pendingViews', 'frozenTabUrls', 'tabProxyOverride', 'navigationRequests']) {
    assert.equal(manager[state].size, 0, state)
  }
})

test('扩展移除失败时关闭、冻结仍会销毁网页', () => {
  const { manager, addView, messages } = createHarness({ removeTab: () => { throw new Error('detached') } })
  addView('closed')
  addView('frozen')
  manager.destroyView('closed')
  manager.setFreezeMinutes(1)
  try {
    manager.checkFreeze()
    assert.deepEqual(messages.filter(([channel]) => channel === 'on:tab-webview:destroy')
      .map(([, { tabId }]) => tabId), ['closed', 'frozen'])
  } finally { manager.setFreezeMinutes(0) }
})

test('后台 Agent 标签保持可操作的视口，释放后恢复普通隐藏布局', () => {
  const { manager, messages, addView } = createHarness()
  addView('a')
  addView('b')
  const rect = { x: 1, y: 2, width: 640, height: 480 }
  manager.setAgentActive('a', true)
  manager.updateMultiBounds([{ tabId: 'a', rect }])
  manager.updateMultiBounds([{ tabId: 'b', rect }])
  const bounds = () => messages.filter(([event, data]) => event === 'on:tab-webview:set-bounds' && data.tabId === 'a').at(-1)[1].bounds
  assert.ok(bounds().width > 0 && bounds().height > 0)
  manager.setAgentActive('a', false)
  assert.equal(bounds().width, 0)
})

test('后台工作区点击不会改动前台焦点，弹出的网页链接留在任务标签', () => {
  const { manager, attachWindowHandler, messages } = createHarness()
  const listeners = {}
  const open = attachWindowHandler('bg', 'https://example.test/', listeners)
  const links = []
  manager.navigate = (id, url) => links.push([id, url])
  manager.setAgentActive('bg', true)
  messages.length = 0
  listeners['input-event']({}, { type: 'mouseDown' })
  listeners.focus()
  open('https://example.test/article')
  assert.deepEqual(messages, [])
  assert.deepEqual(links, [['bg', 'https://example.test/article']])
  manager.setViewVisible('bg', true)
  listeners.focus()
  assert.deepEqual(messages.at(-1), ['on:tab:focused', 'bg'])
})

test('移动端固定逻辑屏幕，居中等比缩放，桌面端恢复最新窗格大小', () => {
  const { views } = createHarness()
  const frames = []
  let device
  const wc = {
    enableDeviceEmulation: params => { device = params },
    disableDeviceEmulation: () => { device = null }
  }
  const win = { isDestroyed: () => false, webContents: { send(channel, payload) {
    if (channel === 'on:tab:phone-frame') frames.push(payload.bounds)
  } } }
  const view = new views.WebviewTabView('a', wc, win)
  view.setBounds({ x: 10, y: 20, width: 1000, height: 1000 })
  view.setVisible(true)
  view.setMobileMode(true)
  assert.deepEqual(device.viewSize, { width: 390, height: 844 })
  assert.deepEqual(view.visibleBounds, { x: 315, y: 98, width: 390, height: 844 })
  assert.deepEqual(frames.at(-1), view.visibleBounds)
  const pane = { x: 50, y: 80, width: 420, height: 600 }
  view.setBounds(pane)
  const { x, y, width, height } = view.visibleBounds
  assert.ok(device.scale < 1 && Math.abs(width / height - 390 / 844) < 0.002)
  assert.ok(Math.abs(x + width / 2 - 260) <= 0.5 && Math.abs(y + height / 2 - 380) <= 0.5)
  view.setVisible(false)
  assert.equal(frames.at(-1), null)
  view.setVisible(true)
  assert.deepEqual(frames.at(-1), view.visibleBounds)
  view.setMobileMode(false)
  assert.equal(device, null)
  assert.equal(frames.at(-1), null)
  assert.deepEqual(view.visibleBounds, pane)
})

test('内置网页点击录制链接时拦截导航和新窗口，只请求导入确认', () => {
  const { attachWindowHandler, messages } = createHarness()
  const listeners = {}
  const popup = attachWindowHandler('site', 'https://example.test/', listeners)
  const link = 'sessionbox://json?data=' + encodeURIComponent(JSON.stringify({ action: 'importRecording', preset: { name: '示例' } }))
  let blocked = false
  listeners['will-navigate']({ isMainFrame: true, preventDefault() { blocked = true } }, link)
  assert.ok(blocked)
  assert.equal(popup(link).action, 'deny')
  popup('sessionbox://json?data=bad')
  assert.deepEqual(messages, [['confirm', '示例'], ['confirm', '示例']])
})

test('设备菜单切换平板、电脑和手机，四边调节只改尺寸，恢复后清除模拟', () => {
  const { manager, addView, handlers } = createHarness()
  let ua = 'Desktop', screen, reloads = 0
  addView('a', {
    getUserAgent: () => ua, setUserAgent: value => { ua = value },
    debugger: { isAttached: () => true },
    enableDeviceEmulation: params => { screen = params },
    disableDeviceEmulation: () => { screen = null }
  })
  manager.forceReload = () => reloads++
  const view = manager.views.get('a').view
  const pane = { x: 0, y: 0, width: 1400, height: 900 }
  view.setBounds(pane)
  view.setVisible(true)
  const select = id => handlers['tab:selectDevice'](null, 'a', id)
  select('ipad-air')
  assert.match(ua, /iPad/)
  assert.deepEqual(screen.viewSize, { width: 820, height: 1180 })
  assert.equal(screen.screenPosition, 'mobile')
  const resize = value => handlers['tab:resizeDevice'](null, 'a', value)
  resize({ width: 600, height: 800 })
  assert.equal(screen.viewSize.width, 820)
  resize(true)
  resize({ width: 600, height: 800 })
  assert.deepEqual(screen.viewSize, { width: 600, height: 800 })
  assert.equal(reloads, 1)
  resize(false)
  select('laptop')
  assert.match(ua, /Windows/)
  assert.equal(screen.screenPosition, 'desktop')
  assert.equal(screen.viewSize.width, 1366)
  select('iphone-15')
  assert.match(ua, /iPhone/)
  assert.deepEqual(screen.viewSize, { width: 393, height: 852 })
  select('reset')
  assert.equal(screen, null)
  assert.deepEqual(view.visibleBounds, pane)
})

test('设备菜单可独立旋转与输入尺寸，保留 UA 和拖动开关，不刷新页面', () => {
  const { manager, addView, handlers } = createHarness()
  let ua = 'Desktop', reloads = 0
  addView('rotate', {
    getUserAgent: () => ua, setUserAgent: value => { ua = value },
    debugger: { isAttached: () => true },
    enableDeviceEmulation() {}, disableDeviceEmulation() {}
  })
  manager.forceReload = () => reloads++
  const view = manager.views.get('rotate').view
  view.setBounds({ x: 0, y: 0, width: 1200, height: 800 })
  const resize = change => handlers['tab:resizeDevice'](null, 'rotate', change)
  const original = resize('rotate')
  assert.deepEqual([original.width, original.height], [800, 1200])
  const phone = handlers['tab:selectDevice'](null, 'rotate', 'iphone-15')
  const phoneUA = ua
  assert.deepEqual(resize('rotate'), { ...phone, width: 852, height: 393 })
  assert.deepEqual(resize('rotate'), phone)
  const custom = { width: 480, height: 900 }
  assert.deepEqual(resize({ custom }), { ...phone, ...custom })
  resize(true)
  assert.deepEqual(resize('rotate'), { ...phone, width: 900, height: 480, resizable: true })
  assert.equal(ua, phoneUA)
  assert.equal(reloads, 1)
})

test('页内搜索在目标网页开始、反向继续和清除', () => {
  const { handlers, addView } = createHarness()
  const calls = []
  addView('page', {
    findInPage: (text, options) => calls.push([text, options]),
    stopFindInPage: action => calls.push(action),
  })
  const find = handlers['tab:findInPage']
  find(null, 'page', '关键词')
  find(null, 'page', '关键词', 'previous')
  find(null, 'page', '')
  assert.deepEqual(calls, [
    ['关键词', { findNext: true, forward: true }],
    ['关键词', { findNext: false, forward: false }],
    'clearSelection',
  ])
})

test('悬停链接和移开时转发目标地址，已替换的网页不再更新状态栏', () => {
  const { attachWindowHandler, messages, addView } = createHarness()
  const listeners = {}
  attachWindowHandler('a', 'https://example.test/', listeners)
  const hover = listeners['update-target-url']
  const url = 'https://example.test/link?q=1#part'
  hover({}, url)
  hover({}, '')
  addView('a')
  hover({}, url)
  assert.deepEqual(messages.filter(([name]) => name === 'on:tab:target-url'), [
    ['on:tab:target-url', 'a', url],
    ['on:tab:target-url', 'a', ''],
  ])
})

test('页面开始播放时通知底栏更新媒体', () => {
  const { attachWindowHandler, messages } = createHarness()
  const listeners = {}
  attachWindowHandler('a', 'https://example.test/', listeners)
  listeners['media-started-playing']()
  assert.ok(messages.some(([name, id]) => name === 'on:tab:media-started' && id === 'a'))
})
