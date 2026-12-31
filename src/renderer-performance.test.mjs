import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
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
  const stores = {
    usePageStore: () => ({ pages: [] }), useContainerStore: () => ({}),
    useTabStore: () => ({ get sortedTabs() { reads++; return tabs } }),
  }
  const { pageTabsOf } = run(setup('./components/sidebar/GroupList.vue') + '\nexport { pageTabsOf }', {
    require: id => id === 'vue' ? { ...vue, onBeforeUnmount() {} } : stores,
    defineProps() {}, defineEmits() {}, localStorage: { getItem: () => null },
  })
  assert.deepEqual(pageTabsOf('p').map(t => t.id), ['b', 'a'])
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

test('Chrome 登录选择绑定原标签，切换后仍可同步且不会重复启动', async () => {
  const events = {}
  const calls = []
  const store = vue.reactive({
    tabs: [{ id: 'mj', url: 'https://www.midjourney.com/auth/signin' }, { id: 'other', url: 'https://example.test/' }],
    chromeLoginTabs: new Set(), activeTabId: 'mj', navStates: new Map(),
  })
  const services = {
    useTabStore: () => store,
    useNotification: () => ({ loading() {}, dismiss() {}, info() {}, error: assert.fail }),
    useIpcEvent: (event, handler) => { events[event] = handler },
    useSplitStore: () => ({ activePanes: [], isSplitActive: false }),
  }
  const globals = {
    window: { api: { tab: { async syncExternalAuth(...args) { calls.push(args); return { ok: true, pending: true } } } } },
    require: id => id === 'vue' ? { ...vue, onUnmounted() {} } : services,
    defineProps: () => ({ tabId: 'mj' }), defineEmits: () => () => {},
  }
  const { activeAuthTabId, dismissAuthBanner } = run(
    setup('./components/tabs/SplitView.vue') + '\nexport { activeAuthTabId, dismissAuthBanner }', globals
  )
  const login = events['tab:chrome-login']
  await Promise.all([login('mj'), login('mj'), login('other')])
  assert.deepEqual(calls.map(args => args.slice(0, 3)), [['mj', 'chrome', 'start']])
  assert.equal(activeAuthTabId.value, 'mj')
  store.activeTabId = 'other'
  assert.equal(activeAuthTabId.value, null)
  store.activeTabId = 'mj'
  const { pendingBrowser } = run(setup('./components/tabs/ExternalAuthBanner.vue') + '\nexport { pendingBrowser }', globals)
  assert.equal(pendingBrowser.value, 'chrome')
  dismissAuthBanner('mj')
  assert.equal(activeAuthTabId.value, null)
})

test('连续关闭 1000 个标签并收到迟到的缩放响应后，历史状态不残留', async () => {
  const { cleanupTabState, fetchZoomLevelAction } = run(
    read('./stores/tab.ts') + '\nexport { cleanupTabState, fetchZoomLevelAction }',
    { window: { api: { tab: { getZoomLevel: async () => 1 } } },
      require: id => id === 'vue' ? vue : { defineStore() {}, useSnifferStore: () => ({ onTabClosed() {} }) } },
  )
  const ctx = { tabs: vue.ref([]) }
  ctx.tabsById = vue.computed(() => new Map(ctx.tabs.value.map(tab => [tab.id, tab])))
  const fields = ['navStates', 'chromeLoginTabs', 'favicons', 'proxyInfos', 'zoomLevels', 'frozenTabIds', 'closingTabIds']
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
  const services = { useWorkspaceStore: () => ({}), usePageStore: () => ({}),
    useContainerStore: () => ({}), useTabStore: () => store }
  let observe, unmount
  const { screenshots } = run(setup('./components/tabs/TabOverviewDialog.vue') + '\nexport { screenshots }', {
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
  })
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
  const { bindElement, attachedTabIds } = run(setup('./components/tabs/WebviewHost.vue') +
    '\nexport { bindElement, attachedTabIds }', {
    window: { api: { on: (name, fn) => { listeners[name] = fn; return () => {} },
      tab: { listRequestedWebviews: async () => [], attachWebview: () => new Promise(r => { complete = r }) } } },
    require: id => id === 'vue' ? { ...vue, onMounted: fn => { mount = fn }, onUnmounted: fn => { unmount = fn } }
      : { useTabStore: () => ({}) },
  })
  await mount()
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
