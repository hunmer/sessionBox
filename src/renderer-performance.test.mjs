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
