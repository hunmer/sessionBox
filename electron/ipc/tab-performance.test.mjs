import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

// 保留实际的 IPC、配置查询与视图逻辑，在 Electron 边界统计读盘和消息次数。
function createHarness({ removeTab = () => {}, chooseLogin = () => 2 } = {}) {
  const data = {
    tabs: [], pages: [{ id: 'page', containerId: 'c', groupId: 'g', url: 'https://home.test' }],
    containers: [{ id: 'c' }], groups: [{ id: 'g', proxyId: 'group' }],
    proxies: ['group', 'container', 'page', 'override'].map(id => ({ id, name: id })),
  }
  let reads = 0
  class Store {
    get store() { reads++; return globalThis.structuredClone(data) }
    get(key, fallback) { return this.store[key] ?? fallback }
  }
  const handlers = {}
  const messages = []
  const win = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 1200, height: 900 }),
    webContents: { send: (...args) => messages.push(args) },
  }
  const mocks = {
    'electron-store': Store,
    electron: { dialog: { showMessageBoxSync: chooseLogin }, ipcMain: { on() {}, handle: (name, fn) => { handlers[name] = fn } } },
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
  const store = load('../services/store.ts')
  Object.assign(mocks, { '../services/store': store, './store': store, '../store': store })
  mocks['./webview/proxy'] = load('../services/webview/proxy.ts')
  mocks['../extensions'] = mocks['./extensions']
  mocks['../plugin-event-bus'] = mocks['./plugin-event-bus']
  mocks['./webview/freeze'] = load('../services/webview/freeze.ts')
  mocks['./webview/sniffer'] = load('../services/webview/sniffer.ts')
  const views = load('../services/webview/tab-view.ts')
  mocks['./webview/tab-view'] = views
  mocks['../services/webview-manager'] = load('../services/webview-manager.ts')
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
      session: { on() {} },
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
  return { manager, data, messages, addView, views, attachWindowHandler, reads: () => reads, restore: handlers['tab:restore-all'] }
}

test('MJ 登录前选 Chrome 或取消会阻止主框架导航，只有 Chrome 通知原标签', () => {
  const handler = 'https://www.midjourney.com/__/auth/handler?authType=signInViaRedirect&providerId=google.com'
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=test'
  for (const [source, target, event, choice] of [
    ['https://www.midjourney.com/auth/signin', handler, 'will-navigate', 0],
    [handler, google, 'will-redirect', 0],
    [handler, google, 'will-navigate', 2],
  ]) {
    const { attachWindowHandler, messages } = createHarness({ chooseLogin: () => choice })
    const listeners = {}
    attachWindowHandler('mj', source, listeners)
    let blocked = false
    listeners[event]({ isMainFrame: true, preventDefault() { blocked = true } }, target)
    assert.equal(blocked, true)
    assert.deepEqual(messages, choice === 0 ? [['on:tab:chrome-login', 'mj']] : [])
  }
})

test('MJ 选择原窗口时只询问一次，子框架和无关网站不受影响', () => {
  let prompts = 0
  const { attachWindowHandler, messages } = createHarness({ chooseLogin: () => { prompts++; return 1 } })
  const listeners = {}
  const target = 'https://accounts.google.com/o/oauth2/v2/auth'
  const main = { isMainFrame: true, preventDefault: () => assert.fail('should continue') }
  attachWindowHandler('other', 'https://example.test/', listeners)
  listeners['will-navigate'](main, target)
  attachWindowHandler('mj', 'https://www.midjourney.com/auth/signin', listeners)
  listeners['will-redirect']({ ...main, isMainFrame: false }, target)
  listeners['will-navigate'](main, 'https://accounts.google.com.example.test/')
  assert.equal(prompts, 0)
  listeners['will-navigate'](main, 'https://www.midjourney.com/__/auth/handler?authType=signInViaRedirect&providerId=google.com')
  listeners['will-redirect'](main, target)
  listeners['will-redirect'](main, 'https://accounts.google.com/v3/signin/identifier')
  assert.equal(prompts, 1)
  assert.deepEqual(messages, [])
})

test('MJ 直接弹出 Google 登录时先询问，Chrome 分支不创建内置新标签', () => {
  const { attachWindowHandler, messages } = createHarness({ chooseLogin: () => 0 })
  const open = attachWindowHandler('mj', 'https://www.midjourney.com/auth/signin')
  assert.deepEqual(open('https://accounts.google.com/o/oauth2/v2/auth'), { action: 'deny' })
  assert.deepEqual(messages, [['on:tab:chrome-login', 'mj']])
})

test('Midjourney 原页回退到 Google 登录时不额外创建弹窗标签', () => {
  const { attachWindowHandler, messages } = createHarness()
  const open = attachWindowHandler('a', 'https://www.midjourney.com/auth/signin')
  const popup = 'https://www.midjourney.com/__/auth/handler?authType=signInViaPopup&providerId=google.com'
  assert.deepEqual(open(popup), { action: 'deny' })
  assert.deepEqual(messages, [])
})

test('正常新窗口和其他站点的登录弹窗仍各转发一次', () => {
  const { attachWindowHandler, messages } = createHarness()
  for (const [id, origin, path] of [
    ['a', 'https://www.midjourney.com', '/imagine'],
    ['b', 'https://example.test', '/__/auth/handler?authType=signInViaPopup&providerId=google.com'],
  ]) {
    const open = attachWindowHandler(id, origin)
    assert.deepEqual(open(origin + path), { action: 'deny' })
    assert.deepEqual(messages.splice(0), [['on:tab:open-url', 'page', origin + path, origin]])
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
