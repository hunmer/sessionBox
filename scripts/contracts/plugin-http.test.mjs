import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import test from 'node:test'
import { load } from './load.mjs'

test('内置 Node 插件只注册路由，重复注册、停用与重新启用不会遗留目录', () => {
  let stops = 0
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const { createPluginContext } = load('electron/services/plugin-context.ts', {
    './plugin-gateway': { pluginGateway },
    './store': { getSessionApiSettings: () => ({ port: 19100, token: 'test' }) },
    './session-service': { startSessionApiServer() {}, stopSessionApiServer() { stops++ } }
  })
  const require = createRequire(import.meta.url)
  const plugins = ['chatglm', 'dola', 'douyin-creator', 'gemini', 'jimeng', 'l0veyou', 'liblib', 'midjourney']
  for (const name of plugins) {
    const plugin = require('../../resources/plugins/' + name + '-api/main.js')
    const { context, cleanupEvents } = createPluginContext({ id: 'sessionbox.' + name + '-api' })
    context.logger.info = () => {}
    plugin.activate(context)
    const [target] = pluginGateway.list()
    assert.equal(target.port, undefined)
    assert.ok(target.routes.includes('GET /health'))
    for (const key of target.routes) {
      const info = structuredClone(target.metadata[key])
      assert.ok(info?.description, name + ' ' + key)
      assert.equal(info.handler, undefined)
      assert.ok(Array.isArray(info.params))
      for (const f of info.params) {
        if (['x-session-page', 'page_id'].includes(f.name)) {
          assert.equal(f.options.source, 'pages')
          assert.ok(f.options.hosts.length)
        }
        if (f.name === 'model') assert.equal(f.options.path, '/v1/models')
        if (f.name === 'tabId') assert.equal(f.options.value, 'tabId')
        if (f.options?.source === 'route') assert.ok(target.routes.includes('GET ' + f.options.path))
      }
    }
    assert.ok(target.routes.some(key => key.startsWith('POST ')))
    assert.throws(() => context.http.route('GET', '/health', () => {}))
    cleanupEvents()
    assert.equal(pluginGateway.list().length, 0)
    plugin.activate(context)
    assert.deepEqual(pluginGateway.list()[0].routes, target.routes)
    cleanupEvents()
  }
  assert.equal(stops, plugins.length * 2)
})

test('独立调试窗口经网关发送请求，其他窗口不能代发', async () => {
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  pluginGateway.route('sessionbox.test', 'GET', '/health', () => {}, { description: '健康检查' })
  const handlers = {}
  const events = []
  let win
  class BrowserWindow extends EventEmitter {
    webContents = { send: channel => events.push(channel) }
    constructor() { super(); win = this }
    loadFile(file, { query }) { this.view = query.view; this.pluginId = query.pluginId }
  }
  const { registerHttpDebug } = load('electron/ipc/plugin-http-debug.ts', {
    electron: { BrowserWindow, ipcMain: { handle(name, fn) { handlers[name] = fn } } },
    'node:path': { join: (...parts) => parts.join('/') },
    '../services/plugin-gateway': { pluginGateway },
    '../services/store': { getSessionApiSettings: () => ({ port: 19100 }) }
  }, {
    __dirname: '.', process: { env: {} },
    fetch(url, options) {
      assert.equal(url, 'http://127.0.0.1:19100/api/test/health')
      assert.equal(options.redirect, 'manual')
      return new Response('ok', { status: 201 })
    }
  })
  registerHttpDebug()
  handlers['plugin:http-open']()
  assert.equal(win.view, 'http-debug')
  assert.equal(win.pluginId, '')
  win.emit('closed')
  const cards = Object.assign(new EventEmitter(), { send: channel => events.push('cards:' + channel) })
  const [plugin] = handlers['plugin:http-list']({ sender: cards })
  handlers['plugin:http-list']({ sender: cards })
  handlers['plugin:http-open']({ sender: cards }, plugin.pluginId)
  assert.equal(win.pluginId, 'sessionbox.test')
  assert.equal(plugin.metadata['GET /health'].description, '健康检查')
  const request = { pluginId: plugin.pluginId, path: '/health', method: 'GET' }
  await assert.rejects(handlers['plugin:http-send']({ sender: {} }, request), /仅限/)
  const result = await handlers['plugin:http-send']({ sender: win.webContents }, request)
  assert.equal(result.status, 201)
  assert.equal(result.text, 'ok')
  events.length = 0
  pluginGateway.unregister(plugin.pluginId)
  await Promise.resolve()
  assert.deepEqual(events, ['cards:on:plugin-http-changed', 'on:plugin-http-changed'])
  cards.emit('destroyed')
  assert.deepEqual(handlers['plugin:http-list']({ sender: win.webContents }), [])
  win.emit('closed')
})

test('插件声明的表单信息可序列化，表单按参数位置和类型组装请求', async () => {
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const schema = { description: '提交任务', params: [
    { name: 'id', in: 'path', type: 'string', example: 'a/b' },
    { name: 'limit', in: 'query', type: 'integer', default: 0 },
    { name: 'x-session-page', in: 'header', type: 'string', example: 'demo' },
    { name: 'stream', type: 'boolean', default: false },
    { name: 'messages', type: 'array', required: true, items: { type: 'object', fields: [
      { name: 'content', type: 'string', required: true }
    ] }, example: [{ content: '你好' }] }
  ] }
  pluginGateway.route('sessionbox.test', 'POST', '/jobs/:id', () => {}, schema)
  const info = structuredClone(pluginGateway.list()[0].metadata['POST /jobs/:id'])
  assert.deepEqual(info, schema)
  const { initialValues, buildRequest } = load('src/lib/http-form.ts')
  const build = values => buildRequest('POST', '/jobs/:id', info.params, values)
  await assert.rejects(build(initialValues(info.params)), /id/)
  const values = initialValues(info.params, true)
  const req = await build(values)
  assert.equal(req.path, '/jobs/a%2Fb?limit=0')
  assert.equal(req.headers['x-session-page'], 'demo')
  assert.deepEqual(JSON.parse(req.body), { stream: false, messages: [{ content: '你好' }] })
  values[1] = '2.4'
  await assert.rejects(build(values), /limit/)
})

test('文件表单自动设置 multipart 边界，保留文件名、内容和普通字段', async () => {
  const { buildRequest } = load('src/lib/http-form.ts')
  const fields = [{ type: 'file', name: 'image', required: true }, { type: 'string', name: 'prompt' }]
  const request = await buildRequest('POST', '/edit', fields, [new File(['sample'], 'image.png'), '测试'])
  const form = await new Response(request.body, { headers: request.headers }).formData()
  assert.equal(form.get('image').name, 'image.png')
  assert.equal(await form.get('image').text(), 'sample')
  assert.equal(form.get('prompt'), '测试')
})

test('动态下拉仅列出站点页面，并按所选账号读取当前插件模型', async () => {
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const pluginId = 'sessionbox.demo'
  const route = 'POST /draw'
  pluginGateway.route(pluginId, 'POST', '/draw', () => {}, { params: [
    { name: 'page', type: 'string', options: { source: 'pages', hosts: ['example.com'] } },
    { name: 'model', type: 'string', options: { source: 'route', path: '/v1/models', kind: 'image' } }
  ] })
  pluginGateway.route(pluginId, 'GET', '/v1/models', () => {})
  const handlers = {}
  const sender = {}
  class BrowserWindow extends EventEmitter {
    webContents = sender.window = { send() {} }
    loadFile() {}
  }
  const { registerHttpDebug } = load('electron/ipc/plugin-http-debug.ts', {
    electron: { BrowserWindow, ipcMain: { handle(key, fn) { handlers[key] = fn } } },
    'node:path': { join: () => '' },
    '../services/plugin-gateway': { pluginGateway },
    '../services/plugin-accounts': load('electron/services/plugin-accounts.ts'),
    '../services/webview-manager': { webviewManager: { listOpenPageViews: () => [
      { pageId: '2', url: 'https://app.example.com/' }
    ] } },
    '../services/store': { getSessionApiSettings: () => ({ port: 19100 }), listPages: () => [
      { id: '1', name: '工作', url: 'https://example.com' },
      { id: '2', name: '私人', url: 'about:blank' },
      { id: '3', name: '其他', url: 'https://notexample.com/?example.com' }
    ] }
  }, {
    __dirname: '.', process: { env: {} },
    fetch(url, init) {
      assert.equal(url, 'http://127.0.0.1:19100/api/demo/v1/models')
      assert.equal(new Headers(init.headers).get('x-session-page'), '2')
      return Response.json({ data: [
        { id: 'a', meta: { type: 'chat' } }, { id: 'b', meta: { type: 'image', label: '绘图' } }
      ] })
    }
  })
  registerHttpDebug()
  handlers['plugin:http-open']()
  const get = name => handlers['plugin:http-options']({ sender: sender.window }, { pluginId, route, name, page: '2' })
  const pages = await get('page')
  assert.deepEqual(pages.map(p => p.value), ['2', '1'])
  assert.match(pages[0].label, /私人/)
  const models = await get('model')
  assert.deepEqual(models.map(m => m.value), ['b'])
  assert.match(models[0].label, /绘图/)
  pluginGateway.unregister(pluginId)
  await assert.rejects(get('model'))
})
