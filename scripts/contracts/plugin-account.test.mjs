import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './load.mjs'

test('插件账号按站点匹配，保存页面 ID 并在重开后解析新的标签 ID', async () => {
  const { resolveAccount } = load('electron/services/plugin-accounts.ts')
  const saved = new Map()
  const storage = { get: key => saved.get(key), set: (key, value) => saved.set(key, value) }
  const pages = [{ id: 'a', name: 'A', url: 'https://example.com' },
    { id: 'b', name: 'B', url: 'https://www.example.com/' },
    { id: 'x', name: 'X', url: 'https://other.com/example.com' }]
  const views = [{ pageId: 'b', tabId: 't1', url: 'https://example.com' }]
  const read = choice => resolveAccount(storage, ['example.com'], true, pages, views, choice)
  assert.equal((await read()).value, 't1')
  await read('b')
  views[0].tabId = 't2'
  assert.equal((await read()).value, 't2')
  await assert.rejects(read('x'))
  views.length = 0
  assert.ok((await read()).error)
  pages.splice(1, 1)
  assert.ok((await read()).error)
  assert.equal((await read('')).selected, '')
})

test('切换账号只通知已加载的插件，加载期间合并变化，重复同步和暂时失效不导航', async () => {
  const { EventEmitter } = await import('node:events')
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, getZoomFactor: () => 1, send() {} })
  const urls = [], events = []
  class BrowserWindow extends EventEmitter {
    webContents = sender
    contentView = { addChildView() {} }
    loadFile() {}
    isDestroyed() { return false }
    getContentSize() { return [800, 600] }
  }
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), {
      async loadURL(url) { urls.push(url) },
      getURL: () => urls.at(-1), send: (...args) => events.push(args)
    })
    setVisible() {}
    setBounds() {}
  }
  const { openPluginShell, syncPluginAccount } = load('electron/services/plugin-windows.ts', {
    electron: { BrowserWindow, WebContentsView, Menu: { buildFromTemplate() {} } },
    'node:path': await import('node:path')
  }, { __dirname: '.', process: { env: {} } })
  await openPluginShell({ id: 'demo' }, 'file:///demo.html')
  const select = value => syncPluginAccount(sender, 'demo', value ? { value } : { error: '失效' })
  select('a')
  select('b')
  await Promise.resolve()
  select('b')
  select('')
  select('c')
  assert.deepEqual(urls, ['file:///demo.html?sessionPage=a'])
  assert.deepEqual(events, [['plugin:account-change', 'b'], ['plugin:account-change', 'c']])
})

test('模型列表只接收当前账号的结果，保留可用模型，失效时提示重选', async () => {
  const handlers = {}
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../../resources/plugins/_shared/account-view.js', import.meta.url), 'utf8')
  const init = new Function('window', 'location', 'Option', 'URLSearchParams',
    source + '\nreturn { onAccountChange, refreshModels }')
  const { onAccountChange, refreshModels } = init({
    addEventListener(name, fn) { handlers[name] = fn }
  }, { search: '?sessionPage=a' }, class Option {
    constructor(label) { this.label = label }
  }, URLSearchParams)
  const select = {
    options: ['keep'], selected: 'keep',
    get value() { return this.selected },
    set value(id) { this.selected = this.options.includes(id) ? id : '' },
    replaceChildren() { this.options = [] },
    prepend(option) { this.placeholder = option.label }
  }
  const update = fetch => refreshModels(select, fetch, models => { select.options = models })
  const slow = Promise.withResolvers()
  const pending = update(() => slow.promise)
  let refresh
  onAccountChange(() => { refresh = update(async () => ['new', 'keep']) })
  handlers['sessionbox:account-change']({ detail: 'b' })
  await refresh
  slow.resolve(['old'])
  await pending
  assert.deepEqual(select.options, ['new', 'keep'])
  assert.equal(select.value, 'keep')
  await update(async () => ['new'])
  assert.equal(select.value, '')
  assert.match(select.placeholder, /重新选择/)
})
