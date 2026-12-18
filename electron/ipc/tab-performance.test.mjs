import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

// 保留实际的 IPC、配置查询与视图逻辑，在 Electron 边界统计读盘和消息次数。
function createHarness() {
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
    electron: { ipcMain: { on() {}, handle: (name, fn) => { handlers[name] = fn } } },
    './extensions': { getExtensionsForContainer: () => ({ selectTab() {} }) },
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
  const views = load('../services/webview/tab-view.ts')
  mocks['./webview/tab-view'] = views
  mocks['../services/webview-manager'] = load('../services/webview-manager.ts')
  const { webviewManager: manager } = mocks['../services/webview-manager']
  load('./tab.ts').registerTabIpcHandlers()
  manager.setMainWindow(win)
  reads = 0
  function addView(id) {
    const view = new views.WebviewTabView(id, { isDestroyed: () => false }, win)
    view.setVisible(false)
    manager.views.set(id, { view, pageId: 'page', containerId: 'c', tabId: id })
  }
  return { manager, data, messages, addView, views, reads: () => reads, restore: handlers['tab:restore-all'] }
}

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
