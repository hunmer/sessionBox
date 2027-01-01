import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { getDomain } from 'tldts'
import * as vue from 'vue'
import { parse } from 'vue/compiler-sfc'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const setup = path => parse(read(path)).descriptor.scriptSetup.content

function run(source, globals) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  new Function('exports', ...Object.keys(globals), outputText)(exports, ...Object.values(globals))
  return exports
}

test('首屏不静态引入聊天、调试面板与表情选择器', () => {
  for (const path of ['./App.vue', './components/sidebar/IconPickerDialog.vue']) {
    const file = ts.createSourceFile(path, setup(path), ts.ScriptTarget.Latest)
    const eager = file.statements.filter(ts.isImportDeclaration).map(n => n.moduleSpecifier.text)
    assert.deepEqual(eager.filter(id => /ChatPanel\.vue|DebuggerPage\.vue|^vue3-emoji-picker$/.test(id)), [])
  }
})

for (const [file, factory, collection, lookup] of [
  ['page', 'usePageStore', 'pages', 'getPage'],
  ['container', 'useContainerStore', 'groups', 'getGroup'],
  ['container', 'useContainerStore', 'containers', 'getContainer'],
]) {
  test(`${collection} 按 ID 批量查询只遍历一次，替换与删除后更新索引`, () => {
    const stores = run(read(`./stores/${file}.ts`), {
      window: { api: {} },
      require: id => id === 'vue' ? vue : { defineStore: (_, setup) => setup },
    })
    const store = stores[factory]()
    let visits = 0
    const list = store[collection]
    list.value = Array.from({ length: 32 }, (_, i) => ({ get id() { visits++; return String(i) } }))
    for (let i = 0; i < 32; i++) assert.ok(store[lookup](String(i)))
    assert.equal(visits, 32)
    list.value[0] = { id: '0', name: 'edited' }
    assert.equal(store[lookup]('0').name, 'edited')
    list.value.shift()
    assert.equal(store[lookup]('0'), undefined)
  })
}

test('侧栏只分组一次，保留标签顺序并响应页面归属变动', () => {
  let reads = 0
  const tabs = vue.reactive([{ id: 'b', pageId: 'p' }, { id: 'a', pageId: 'p' }])
  const mcp = vue.reactive({ spaces: [{ tabId: 'a', control: 'agent' }] })
  const stores = {
    useMcpStore: () => mcp,
    usePageStore: () => ({ pages: [] }), useContainerStore: () => ({}),
    useTabStore: () => ({ get sortedTabs() { reads++; return tabs } }),
  }
  const { pageTabsOf, agentTabIds } = run(setup('./components/sidebar/GroupList.vue') + '\nexport { pageTabsOf, agentTabIds }', {
    require: id => id === 'vue' ? { ...vue, onBeforeUnmount() {} } : stores,
    defineProps() {}, defineEmits() {}, localStorage: { getItem: () => null },
  })
  assert.deepEqual(pageTabsOf('p').map(t => t.id), ['b', 'a'])
  assert.deepEqual([...agentTabIds.value], ['a'])
  mcp.spaces = [{ tabId: 'a', control: 'user' }]
  assert.equal(agentTabIds.value.size, 0)
  assert.deepEqual(pageTabsOf('q'), [])
  assert.equal(reads, 1)
  tabs[0].pageId = 'q'
  assert.deepEqual(pageTabsOf('q').map(t => t.id), ['b'])
  assert.deepEqual(pageTabsOf('p').map(t => t.id), ['a'])
})

test('窗口隐藏时暂停内存采样，恢复时立即刷新，卸载后不再采样', () => {
  const document = new globalThis.EventTarget()
  document.hidden = false
  let mount, unmount, samples = 0
  const timers = new Set()
  run(setup('./components/sidebar/MemoryInfo.vue'), {
    require: () => ({ ...vue, onMounted: fn => { mount = fn }, onUnmounted: fn => { unmount = fn } }),
    window: { api: { system: { memory: () => { samples++; return {} } } } },
    document, defineProps() {},
    setInterval: fn => { timers.add(fn); return fn },
    clearInterval: fn => timers.delete(fn),
  })
  const setHidden = hidden => {
    document.hidden = hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }
  mount()
  assert.equal(samples, 1)
  setHidden(true)
  for (let i = 0; i < 12; i++) timers.forEach(fn => fn())
  assert.equal(samples, 1)
  setHidden(false)
  assert.equal(samples, 2)
  assert.equal(timers.size, 1)
  unmount()
  setHidden(true)
  setHidden(false)
  assert.equal(timers.size, 0)
  assert.equal(samples, 2)
})

test('仅原生 WebContentsView 监测浮层，退出后不再调度全页扫描', () => {
  let scans = 0, observers = 0
  const overlay = run(read('./lib/webview-overlay.ts'), {
    require: () => vue,
    document: { body: {}, querySelectorAll() { scans++; return [] } },
    window: { requestAnimationFrame(fn) { fn(); return null } },
    MutationObserver: class {
      observe() { observers++ }
      disconnect() { observers-- }
    },
  })
  assert.match(setup('./App.vue'), /if \(tabImplementation.value === 'browsercontent'\) startWebviewOverlayDetection\(\)/)
  overlay.webviewOverlayShow()
  assert.deepEqual([observers, scans], [0, 0])
  overlay.startWebviewOverlayDetection()
  overlay.webviewOverlayHide()
  assert.deepEqual([observers, scans], [1, 2])
  overlay.stopWebviewOverlayDetection()
  overlay.webviewOverlayHide()
  assert.deepEqual([observers, scans], [0, 2])
})

test('虚拟拖拽按完整顺序移动，保留视口外与折叠的标签，禁止移动固定项', () => {
  const { moveTab } = run(read('./components/tabs/tab-list.ts'), {})
  const tabs = Array.from({ length: 500 }, (_, i) => ({ id: String(i), pinned: i === 0 }))
  const ids = tabs.map(t => t.id)
  assert.deepEqual(moveTab(tabs, '1', '497', true), [ids[0], ...ids.slice(2, 498), '1', '498', '499'])
  assert.deepEqual(moveTab(tabs, '499', '1', false), ['0', '499', ...ids.slice(1, 499)])
  assert.equal(moveTab(tabs, '0', '499', false), null)
  assert.equal(moveTab(tabs, 'gone', '499', false), null)
  assert.deepEqual(tabs.map(t => t.id), ids)
})

test('从网页打开录制管理中心、下载或历史记录时激活独立标签，保留原网页', async () => {
  const calls = []
  const tab = {
    create(pageId, url) {
      calls.push(['create', pageId, url])
      return { id: url, url, pageId: '' }
    },
    update: (id, data) => calls.push(['update', id, data]),
    switch: id => calls.push(['switch', id]),
    getZoomLevel: () => 0,
  }
  const { useTabStore } = run(read('./stores/tab.ts'), {
    window: { api: { tab } },
    localStorage: { getItem: () => null, setItem() {} },
    require: id => id === 'vue' ? vue : {
      defineStore: (_, setup) => setup,
      useWorkspaceStore: () => ({ lastTabIds: new Map() }),
      useSplitStore: () => ({ isSplitActive: false }),
    },
  })
  const store = useTabStore()
  store.tabs.value = [{ id: 'web', pageId: 'account', url: 'https://example.test/' }]
  await store.navigate('web', 'session://recordings')
  assert.deepEqual(calls.splice(0), [
    ['create', null, 'sessionbox://recordings'], ['switch', 'sessionbox://recordings'],
  ])
  for (const path of ['downloads', 'history']) {
    store.activeTabId.value = 'web'
    await store.openInternalPage(path)
    const url = `sessionbox://${path}`
    assert.deepEqual(calls.splice(0), [['create', null, url], ['switch', url]])
    assert.equal(store.activeTabId.value, url)
    assert.equal(store.tabs.value[0].url, 'https://example.test/')
  }
})

test('Chrome 标签绑定原容器，切换不抢占内置视图或激活分屏', async () => {
  const calls = []
  const { switchTab, activateCreatedTab } = run(
    read('./stores/tab.ts') + '\nexport { switchTab, activateCreatedTab }',
    { window: { api: { tab: { switch: id => calls.push(id) } } },
      require: id => id === 'vue' ? vue : { defineStore() {} } },
  )
  const ctx = { tabsById: vue.ref(new Map([['site', { opensInChrome: true }]])), activeTabId: vue.ref('other') }
  await activateCreatedTab(ctx, { id: 'site', opensInChrome: true }, 'pane')
  await switchTab(ctx, 'site')
  assert.deepEqual(calls, ['site', 'site'])
  assert.equal(ctx.activeTabId.value, 'other')
})

test('新建容器默认 SessionBox，选择 Chrome 后独立保存并重置下次新建表单', async () => {
  const saved = []
  const services = {
    useContainerStore: () => ({ containers: [], createContainer: data => saved.push(data) }),
    useProxyStore: () => ({ proxies: [] }),
  }
  const form = run(setup('./components/settings/SettingsContainer.vue') +
    '\nexport { startCreate, startEdit, editName, editType, saveEdit }', {
    require: id => id === 'vue' ? vue : services,
  })
  form.startEdit({ id: 'old', name: 'old' })
  assert.equal(form.editType.value, 'sessionbox')
  form.startCreate()
  form.editName.value = 'C'
  form.editType.value = 'chrome'
  await form.saveEdit()
  assert.equal(saved[0].type, 'chrome')
  form.startCreate()
  assert.equal(form.editType.value, 'sessionbox')
})

test('只在可见标签进入 Google 登录时询问一次，切换标签仍可同步，离开后可再次询问', async () => {
  const listeners = {}, calls = []
  const api = {
    on: (name, fn) => { listeners[name] = fn },
    tab: {
      update() {},
      chooseGoogleLogin: async id => { calls.push(['choose', id]); return 'chrome' },
      syncExternalAuth: async (id, browser, phase) => {
        calls.push([id, browser, phase])
        return { ok: true, pending: phase === 'start' }
      },
    },
  }
  const store = vue.reactive({ googleLogins: new Map() })
  const services = {
    defineStore() {}, useTabStore: () => store, useHistoryStore: () => ({ addHistory() {} }),
    useNotification: () => ({ loading() {}, dismiss() {}, info() {} }),
    ...run(read('../shared/google-login.ts'), {}),
  }
  let mount
  const globals = {
    window: { api }, defineProps: () => ({ tabId: 'a' }), defineEmits: () => () => {},
    require: id => id === 'vue' ? { ...vue, onMounted: fn => { mount = fn } } : services,
  }
  const { registerMetadataListeners } = run(read('./stores/tab.ts') + '\nexport { registerMetadataListeners }', globals)
  registerMetadataListeners({ tabsById: vue.ref(new Map([['a', { id: 'a' }]])), googleLogins: vue.toRef(store, 'googleLogins') })
  const navigate = url => listeners['tab:url-updated']('a', url)
  const child = open => listeners['tab:google-login-window']('a', open)
  const banner = () => run(setup('./components/tabs/ExternalAuthBanner.vue') + '\nexport { start }', globals)
  navigate('https://accounts.google.com/signin')
  assert.deepEqual(calls, [])
  banner()
  await mount()
  navigate('https://accounts.google.com/signin/password')
  const next = banner()
  await mount()
  await next.start('chrome')
  assert.deepEqual(calls, [['choose', 'a'], ['a', 'chrome', 'start'], ['a', 'chrome', 'complete']])
  navigate('https://site.test/')
  assert.equal(store.googleLogins.size, 0)
  navigate('https://accounts.google.cn/signin')
  banner()
  await mount()
  assert.equal(calls.filter(([name]) => name === 'choose').length, 2)
  navigate('https://site.test/')
  child(true)
  banner()
  await mount()
  assert.equal(calls.filter(([name]) => name === 'choose').length, 3)
  child(false)
  assert.equal(store.googleLogins.size, 0)
  listeners['tab:chrome-login']('a')
  banner()
  await mount()
  assert.equal(calls.filter(([name]) => name === 'choose').length, 3)
  assert.deepEqual(calls.at(-1), ['a', 'chrome', 'start'])
  navigate('https://site.test/#login')
  const resumed = banner()
  await mount()
  await resumed.start('chrome')
  assert.deepEqual(calls.at(-1), ['a', 'chrome', 'complete'])
})

test('连续关闭 1000 个标签并收到迟到的缩放响应后，历史状态不残留', async () => {
  const { cleanupTabState, fetchZoomLevelAction } = run(
    read('./stores/tab.ts') + '\nexport { cleanupTabState, fetchZoomLevelAction }',
    { window: { api: { tab: { getZoomLevel: async () => 1 } } },
      require: id => id === 'vue' ? vue : { defineStore() {}, useSnifferStore: () => ({ onTabClosed() {} }) } },
  )
  const ctx = { tabs: vue.ref([]) }
  ctx.tabsById = vue.computed(() => new Map(ctx.tabs.value.map(tab => [tab.id, tab])))
  const fields = ['navStates', 'googleLogins', 'favicons', 'proxyInfos', 'zoomLevels', 'frozenTabIds', 'closingTabIds']
  for (const key of fields) ctx[key] = vue.ref(new Map())
  const pending = []
  for (let i = 0; i < 1000; i++) {
    const id = String(i)
    ctx.tabs.value.push({ id })
    for (const key of fields) ctx[key].value.set(id, true)
    pending.push(fetchZoomLevelAction(ctx, id))
    cleanupTabState(id, ctx)
  }
  await Promise.all(pending)
  for (const key of fields) assert.equal(ctx[key].value.size, 0, key)
})

test('标签概览只截取可见网页，每批至多 4 个，隐藏、关闭和过期响应不再占用预览', async () => {
  const props = vue.reactive({ open: false })
  const document = new globalThis.EventTarget()
  document.hidden = false
  const timers = new Set()
  const calls = []
  const store = { sortedTabs: Array.from({ length: 500 }, (_, i) => ({ id: String(i), url: 'https://example.test' })),
    frozenTabIds: new Set(['2']) }
  store.sortedTabs[0].workspaceId = 'w0'
  const services = { useWorkspaceStore: () => ({}), usePageStore: () => ({ pages: [] }),
    useMcpStore: () => ({ spaces: [] }), useContainerStore: () => ({}), useTabStore: () => store }
  let observe, unmount
  const globals = {
    document, defineProps: () => props, defineEmits() {},
    window: { api: { tab: { capture: ids => new Promise(resolve => calls.push({ ids, resolve })) } },
      IntersectionObserver: class {
        constructor(fn) { observe = fn }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    },
    require: id => id === 'vue' ? { ...vue, onUnmounted: fn => { unmount = fn } } : services,
    setInterval: fn => { timers.add(fn); return fn }, clearInterval: fn => timers.delete(fn),
  }
  Object.assign(services, run(read('./composables/useTabPreviews.ts'), globals))
  const { screenshots, tabsForWorkspace } = run(setup('./components/tabs/TabOverviewDialog.vue') + '\nexport { screenshots, tabsForWorkspace }', globals)
  assert.ok(tabsForWorkspace('w0').includes(store.sortedTabs[0]))
  assert.ok(!tabsForWorkspace('w1').includes(store.sortedTabs[0]))
  props.open = true
  await vue.nextTick()
  assert.equal(calls.length, 0)
  const entry = (id, isIntersecting = true) => ({ target: { dataset: { previewId: id } }, isIntersecting })
  observe(['1', '2', '3', '4', '5', '6'].map(id => entry(id)))
  await vue.nextTick()
  assert.deepEqual(calls[0].ids, ['1', '3', '4', '5'])
  timers.forEach(fn => fn())
  assert.equal(calls.length, 1)
  observe([entry('1', false)])
  calls[0].resolve({ 1: 'old', 3: 'image', 4: 'image', 5: 'image' })
  await vue.nextTick()
  assert.deepEqual(calls[1].ids, ['6'])
  assert.equal(screenshots.value.size, 3)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  calls[1].resolve({ 6: 'late' })
  await vue.nextTick()
  assert.equal(timers.size, 0)
  assert.equal(screenshots.value.size, 0)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await vue.nextTick()
  assert.equal(calls.length, 3)
  props.open = false
  await vue.nextTick()
  calls[2].resolve({ 6: 'stale' })
  await vue.nextTick()
  assert.equal(timers.size, 0)
  assert.equal(screenshots.value.size, 0)
  unmount()
})

test('已关闭网页的绑定响应不会重新登记 WebContents', async () => {
  let mount, unmount, ready, complete
  const listeners = {}
  const { bindElement, attachedTabIds, views } = run(setup('./components/tabs/WebviewHost.vue') +
    '\nexport { bindElement, attachedTabIds, views }', {
    window: { api: { on: (name, fn) => { listeners[name] = fn; return () => {} },
      tab: { listRequestedWebviews: async () => [], attachWebview: () => new Promise(r => { complete = r }) } } },
    require: id => id === 'vue' ? { ...vue, onMounted: fn => { mount = fn }, onUnmounted: fn => { unmount = fn } }
      : { useTabStore: () => ({}) },
  })
  await mount()
  listeners['tab-webview:create']({ tabId: 'a' })
  listeners['tab-webview:set-visible']({ tabId: 'a', visible: false, preview: true })
  assert.equal(views.value.a.preview, true)
  assert.equal(views.value.a.visible, false)
  listeners['tab-webview:set-visible']({ tabId: 'a', visible: true })
  assert.equal(views.value.a.preview, false)
  bindElement('a', { getWebContentsId: () => 1, addEventListener: (_, fn) => { ready = fn } })
  ready()
  listeners['tab-webview:destroy']({ tabId: 'a' })
  complete(true)
  await vue.nextTick()
  assert.equal(attachedTabIds.size, 0)
  unmount()
})

test('悬停截图在缓存过期和导航时释放，卸载后丢弃进行中的截图', async () => {
  const props = vue.reactive({ tab: { id: 'a', url: 'https://example.test' } })
  let unmount, finish
  const timers = new Set()
  const { capturePreview, screenshotUrl } = run(setup('./components/tabs/TabItem.vue') +
    '\nexport { capturePreview, screenshotUrl }', {
    defineProps: () => props,
    window: { api: { tab: { capture: () => new Promise(r => { finish = r }) } } },
    setTimeout: fn => { timers.add(fn); return fn }, clearTimeout: fn => timers.delete(fn),
    require: id => id === 'vue' ? { ...vue, onBeforeUnmount: fn => { unmount = fn } }
      : { useTabStore: () => ({ favicons: new Map([['a', 'icon']]), frozenTabIds: new Set() }),
          usePageStore: () => ({}), useSplitStore: () => ({}) },
  })
  async function capture() {
    const task = capturePreview()
    finish({ a: 'image' })
    await task
    assert.equal(screenshotUrl.value, 'image')
  }
  await capture()
  timers.forEach(fn => fn())
  assert.equal(screenshotUrl.value, null)
  await capture()
  props.tab.url = 'https://example.test/next'
  await vue.nextTick()
  assert.equal(screenshotUrl.value, null)
  const pending = capturePreview()
  unmount()
  finish({ a: 'stale' })
  await pending
  assert.equal(screenshotUrl.value, null)
  assert.equal(timers.size, 0)
})

test('横竖标签栏限制渲染范围，聚焦折叠成员时展开，拖动时保留视口外的源', async () => {
  const virtual = await import('@tanstack/vue-virtual')
  const rows = Array.from({ length: 500 }, (_, i) => ({
    id: String(i), groupName: 'group', isGroupStart: i === 0,
  }))
  const store = vue.reactive({ groupedWorkspaceTabs: rows, activeTabId: '0', closingTabIds: new Set() })
  const split = vue.reactive({ isSplitActive: false, focusedPane: { activeTabId: '499' } })
  for (const vertical of [false, true]) {
    split.isSplitActive = false
    const scope = vue.effectScope()
    const state = scope.run(() => run(setup('./components/tabs/TabList.vue') +
      '\nexport { rows, list, slotProps, dragId, activeIndex, onWheel, onItemExpanded }', {
      defineProps: () => ({ vertical }), defineSlots() {},
      require: id => {
        if (id === 'vue') return { ...vue, onMounted() {} }
        if (id === '@tanstack/vue-virtual') return {
          ...virtual,
          useVirtualizer: options => virtual.useVirtualizer(vue.computed(() =>
            ({ ...options.value, initialRect: { width: 800, height: 600 }, scrollToFn() {} }))),
        }
        return { useTabStore: () => store, useSplitStore: () => split }
      },
    }))
    try {
      const range = () => state.list.value.getVirtualItems().map(item => item.index)
      assert.ok(range().length > 0 && range().length <= 26)
      const scroll = { scrollLeft: 0, scrollWidth: 2000, clientWidth: 800 }
      const event = { currentTarget: scroll, deltaY: 100, preventDefault() {} }
      state.onWheel(event)
      state.onWheel({ ...event, ctrlKey: true })
      state.onWheel({ ...event, deltaX: 50 })
      assert.equal(scroll.scrollLeft, vertical ? 0 : 100)
      state.dragId.value = '499'
      await vue.nextTick()
      assert.equal(range().at(-1), 499)
      state.dragId.value = null
      state.slotProps(rows[0]).toggle()
      await vue.nextTick()
      assert.equal(state.rows.value.length, 1)
      assert.equal(state.slotProps(rows[0]).count, 500)
      split.isSplitActive = true
      await vue.nextTick()
      assert.equal(state.activeIndex.value, 499)
      assert.equal(state.rows.value.length, 500)
      store.groupedWorkspaceTabs = rows.slice(-40)
      await vue.nextTick()
      assert.equal(state.activeIndex.value, 39)
      let reveals = 0
      const currentTarget = { scrollIntoView() { reveals++ } }
      for (const tab of state.rows.value) {
        for (const propertyName of ['opacity', 'width', 'height']) {
          state.onItemExpanded({ currentTarget, propertyName }, tab)
        }
      }
      assert.equal(reveals, 1)
      store.groupedWorkspaceTabs = rows
    } finally { scope.stop() }
  }
})

test('工作区菜单保留空工作区，概览只显示有标签的工作区，优先任务页与最近访问', () => {
  const workspaces = [
    { id: '__default__' }, { id: 'work' }, { id: 'agent', source: 'agent' }, { id: 'empty' }
  ]
  const sortedTabs = vue.reactive([
    { id: 'old', pageId: '' },
    { id: 'first', pageId: 'p' }, { id: 'last', workspaceId: 'work' },
    { id: 'task', workspaceId: 'agent' }, { id: 'note', workspaceId: 'agent' },
  ])
  const services = {
    useWorkspaceStore: () => ({ sortedWorkspaces: workspaces, lastTabIds: new Map([['work', 'last'], ['agent', 'note']]) }),
    useMcpStore: () => ({ spaces: [{ workspaceId: 'agent', tabId: 'task', control: 'agent' }] }),
    useTabStore: () => ({ sortedTabs, frozenTabIds: new Set() }),
    useContainerStore: () => ({ getGroup: () => ({ workspaceId: 'work' }) }),
    usePageStore: () => ({ getPage: id => id === 'p' ? { groupId: 'group' } : undefined }),
    useThemeStore: () => ({})
  }
  const { cards, previewCards } = run(setup('./components/WorkspaceSwitcher.vue') + '\nexport { cards, previewCards }', {
    require: id => id === 'vue' ? vue : services,
    defineProps: () => ({ workspaces }),
  })
  assert.deepEqual(cards.value.map(c => [c.workspace.id, c.tab?.id, c.count]), [
    ['__default__', 'old', 1], ['work', 'last', 2], ['agent', 'task', 2], ['empty', undefined, 0]
  ])
  assert.deepEqual(previewCards.value.map(c => c.workspace.id), ['__default__', 'work', 'agent'])
  sortedTabs.splice(0)
  assert.equal(previewCards.value.length, 0)
  assert.equal(cards.value.length, 4)
})

test('菜单只允许快捷删除 Agent 工作区，避免重复点击和意外切换', async () => {
  const calls = []
  const services = {
    useWorkspaceStore: () => ({ isDefaultWorkspace: id => id === '__default__' }),
    useMcpStore: () => ({ spaces: [] }), usePageStore: () => ({}),
    useTabStore: () => ({}), useContainerStore: () => ({}), useThemeStore: () => ({})
  }
  const { quickDelete } = run(setup('./components/WorkspaceSwitcher.vue') + '\nexport { quickDelete }', {
    require: id => id === 'vue' ? vue : services,
    defineProps: () => ({}),
    window: { api: { mcp: { deleteWorkspace: async id => calls.push(id) } } }
  })
  await quickDelete({ id: 'legacy' })
  await quickDelete({ id: 'user', source: 'user' })
  await quickDelete({ id: '__default__', source: 'agent' })
  const agent = { id: 'agent', source: 'agent' }
  await Promise.all([quickDelete(agent), quickDelete(agent)])
  assert.deepEqual(calls, ['agent'])
})

test('清理入口含空的已结束工作区，排除用户创建、运行和接管中工作区，防止重复提交', async () => {
  const workspaces = [
    { id: 'user', source: 'user' }, { id: 'old' },
    ...['running', 'manual', 'done', 'empty'].map(id => ({ id, source: 'agent' }))
  ]
  const mcp = vue.reactive({ spaces: [
    { workspaceId: 'running', control: 'agent' }, { workspaceId: 'manual', control: 'user' }
  ] })
  const calls = []
  const services = {
    useWorkspaceStore: () => ({ sortedWorkspaces: workspaces, lastTabIds: new Map(), isDefaultWorkspace: () => false }),
    useMcpStore: () => mcp, usePageStore: () => ({}), useContainerStore: () => ({}), useThemeStore: () => ({}),
    useTabStore: () => ({ sortedTabs: [{ id: 't1', workspaceId: 'done' }], frozenTabIds: new Set() }),
    toast: { success() {}, info() {} }
  }
  const { finishedCount, clearFinished } = run(setup('./components/WorkspaceSwitcher.vue') + '\nexport { finishedCount, clearFinished }', {
    require: id => id === 'vue' ? vue : services,
    defineProps: () => ({ workspaces }),
    window: { api: { mcp: { clearFinishedWorkspaces: async () => {
      calls.push('clear')
      return { deleted: 2, skipped: 0 }
    } } } }
  })
  assert.equal(finishedCount.value, 2)
  await Promise.all([clearFinished(), clearFinished()])
  assert.deepEqual(calls, ['clear'])
  mcp.spaces.push({ workspaceId: 'done', control: 'agent' }, { workspaceId: 'empty', control: 'agent' })
  assert.equal(finishedCount.value, 0)
  await clearFinished()
  assert.deepEqual(calls, ['clear'])
})

test('管理中心编辑在调试面板加载步骤，保存只更新原 ID', async () => {
  const calls = []
  const store = vue.reactive({ pendingDebuggerPreset: { id: 'original', editSteps: true } })
  const api = {
    loadActionPreset: async id => ({ success: true, item: { name: '原录制' }, run: { id, steps: [{ id: 'a', type: 'click' }] } }),
    updateActionPreset: async (id, patch) => { calls.push([id, patch]); return { success: true } },
    saveActionPreset: async () => { calls.push('新增'); return { success: true } },
  }
  const panel = run(setup('./components/debugger/DebuggerPage.vue') +
    '\nexport { activeMode, editorSteps, saveRun, presetName }', {
    window: { api: { debugger: api } },
    require: id => id === 'vue' ? { ...vue, onMounted() {}, onBeforeUnmount() {} } : {
      useTabStore: () => ({}), useChatUIStore: () => store,
      recordings: vue.ref([]), refreshRecordings: async () => {},
      toast: { loading() {}, success() {}, error: assert.fail },
    },
  })
  await vue.nextTick()
  assert.equal(panel.activeMode.value, 'edit')
  assert.equal(panel.presetName.value, '原录制')
  panel.editorSteps.value[0].type = 'hover'
  await panel.saveRun()
  assert.deepEqual(calls, [['original', { name: '原录制', steps: [{ id: 'a', type: 'hover' }] }]])
})

test('录制按主域名筛选，保留子域名搜索与卡片信息', () => {
  const model = run(read('./components/debugger/recordings.ts'), { require: () => vue })
  model.recordings.value = ['a.example.com', 'b.example.com', 'app.example.com.cn', '127.0.0.1']
    .map(host => ({ name: host.split('.')[0], initialUrl: 'https://' + host }))
  const page = run(setup('./components/debugger/RecordingsPage.vue') + '\nexport { sites, site, query, filtered }', {
    require: id => id === 'vue' ? { ...vue, onMounted() {} } : { ...model, getDomain, useChatUIStore: () => ({}) },
  })
  assert.deepEqual([...page.sites.value.keys()], ['example.com', 'example.com.cn', '127.0.0.1'])
  page.site.value = 'example.com'
  assert.equal(page.filtered.value.length, 2)
  page.query.value = 'b.example'
  assert.deepEqual(page.filtered.value.map(card => card.host), ['b.example.com'])
})

test('历史记录仅合并连续相同的 URL，保留最新标题和时间', async () => {
  const rows = []
  const history = {
    add: entry => rows.push({ ...entry, id: rows.length + 1 }),
    count: () => rows.length,
    orderBy: () => ({ last: () => rows.at(-1) }),
    update: (id, changes) => Object.assign(rows[id - 1], changes),
  }
  const db = { history, transaction: (_, table, write) => write() }
  let now = 0
  const { useHistoryStore } = run(read('./stores/history.ts'), {
    Date: { now: () => ++now },
    require: id => id === 'pinia' ? { defineStore: (_, setup) => setup } : { db, MAX_HISTORY: 100 },
  })
  const store = useHistoryStore()
  await store.addHistory('https://a.test', '旧')
  await store.addHistory('https://a.test', '新')
  await store.addHistory('https://b.test', '其他')
  await store.addHistory('https://a.test', '再次访问')
  assert.deepEqual(rows.map(({ title, time }) => [title, time]), [['新', 2], ['其他', 3], ['再次访问', 4]])
})

test('录制预览按顺序展示步骤，切换请求时重新折叠，重复点击只确认一次', async () => {
  const events = {}, results = []
  const dialog = run(setup('./components/debugger/RecordingImportDialog.vue') +
    '\nexport { preview, expanded, respond }', {
    window: { api: { debugger: { resolveRecordingImport: async (...args) => results.push(args) } } },
    require: id => id === 'vue' ? vue : { useIpcEvent: (name, fn) => { events[name] = fn } },
  })
  const open = events['recording:preview']
  open({ id: 'first', steps: [{ type: 'click' }, { type: 'input' }] })
  open({ id: 'second', steps: [{ type: 'scroll' }] })
  assert.equal(dialog.expanded.value, false)
  dialog.expanded.value = true
  assert.deepEqual(dialog.preview.value.steps.map(step => step.type), ['click', 'input'])
  dialog.expanded.value = false
  assert.equal(dialog.preview.value.id, 'first')
  dialog.expanded.value = true
  await Promise.all([dialog.respond(true), dialog.respond(true)])
  assert.equal(dialog.preview.value.id, 'second')
  assert.equal(dialog.expanded.value, false)
  await dialog.respond(false)
  assert.equal(dialog.preview.value, undefined)
  assert.deepEqual(results, [['first', true], ['second', false]])
})

test('数据设置同时提供数据同步和数据管理', () => {
  assert.ok(setup('./components/settings/SettingsDialog.vue').includes("key: 'sync', label: '数据'"))
  const template = parse(read('./components/settings/SettingsSync.vue')).descriptor.template.content
  assert.match(template, /数据同步/)
  assert.match(template, /<SettingsDataManagement/)
})

test('脚本录制面板只向同源页面发出一次参数化运行请求并显示校验结果', async () => {
  const calls = []
  const store = vue.reactive({ activeTab: { id: 'tab', url: 'https://app.test:8443/start' } })
  const panel = run(setup('./components/debugger/ScriptRecording.vue') +
    '\nexport { play, params, output, status, error }', {
    require: id => id === 'vue' ? vue : { useTabStore: () => store },
    defineProps: () => ({ script: { id: 'script1', origin: 'https://app.test', keys: ['size'] } }),
    window: { api: { debugger: { runScriptRecording: async (...args) => {
      calls.push(args)
      return { success: true, checked: true, result: 7 }
    } } } },
  })
  assert.deepEqual(JSON.parse(panel.params.value), { size: '' })
  await panel.play()
  assert.equal(calls.length, 0)
  store.activeTab.url = 'https://app.test/page'
  panel.params.value = '{'
  await panel.play()
  assert.match(panel.error.value, /JSON/)
  panel.params.value = '{"size":6}'
  await Promise.all([panel.play(), panel.play()])
  assert.deepEqual(calls, [['tab', 'script1', { size: 6 }]])
  assert.equal(panel.status.value, '校验通过')
  assert.equal(panel.output.value, '7')
})
