import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { load } from './load.mjs'

test('API 插件默认打开调试窗口，抖音创作者保留工作台', () => {
  for (const name of ['bilibili','jimeng','liblib','l0veyou','chatglm','dola','gemini','doubao','qianwen','midjourney','douyin','douyin-creator']) {
    const { defaultBehavior } = JSON.parse(readFileSync(new URL('../../resources/plugins/' + name + '-api/info.json', import.meta.url)))
    assert.equal(defaultBehavior.type, name === 'douyin-creator' ? 'browserWindow' : 'httpDebug', name)
  }
})

test('SSE 解析跨块、换行、多行数据和结束标记，区分思考与正文', () => {
  const { parsePreview } = load('src/lib/http-preview.ts')
  const data = 'event: message\r\ndata: {"choices":[{"delta":{"reasoning_content":"想"}}]}\r\n\r\ndata: {"choices":\ndata: [{"delta":{"content":"**你"}}]}\n\ndata: 好**\n\ndata: [DONE]\n\ndata: {"unfinished"'
  const view = parsePreview(data, 'text/event-stream', '/v1/chat/completions', true)
  assert.equal(view.reasoning, '想')
  assert.equal(view.markdown, '**你好**')
})

test('识别媒体、无扩展名地址与 Base64，排除危险协议和重复项', () => {
  const { parsePreview } = load('src/lib/http-preview.ts')
  const data = { data: [{url:'https://cdn.test/p'}, {video_url:'https://cdn.test/v'}, {audio_url:'https://cdn.test/a'}, {b64_json:'YWJj'}, {url:'file:///tmp/x'}, {url:'javascript:alert(1)'}, {url:'https://cdn.test/p'}] }
  const view = parsePreview(JSON.stringify(data), 'application/json', '/v1/images/generations')
  assert.deepEqual(view.media.map(x => x.kind), ['image','video','audio','image'])
  assert.equal(parsePreview('## 标题','text/markdown','/').markdown, '## 标题')
})

test('统一账户信息支持零余额、积分、会员到期状态和并发数', () => {
  const { accountDetails } = load('src/lib/http-preview.ts')
  assert.deepEqual(accountDetails({ balance: 0, concurrency: 2 }), ['余额 0','并发 2'])
  assert.deepEqual(accountDetails({ credit: { totalCredit: 12 } }), ['积分 12'])
  assert.deepEqual(accountDetails({ power: { usable: 3, total: 10 }, member: {level:'VIP',effective:false} }), ['积分 3 / 10','会员 VIP（已失效）'])
})

test('Midjourney 生图表单声明分组并复用路由参数、账号和提交校验', async () => {
  const { createRequire } = await import('node:module')
  const plugin = createRequire(import.meta.url)('../../resources/plugins/midjourney-api/main.js')
  let routes
  plugin.activate({ http: { mount(factory) { routes = factory({}) } } })
  const { form, params } = routes['POST /v1/images/generations']
  assert.equal(form.submit, '生成图片')
  const names = form.groups.flatMap(group => group.fields)
  assert.ok(names.includes('prompt') && names.includes('version'))
  assert.ok(names.every(name => params.some(p => p.name === name)))
  const { buildRequest, initialValues } = load('src/lib/http-form.ts')
  const values = initialValues(params)
  for (const [key,value] of Object.entries({prompt:'山谷',version:'7',stylize:'0','x-session-page':'test'})) {
    values[params.findIndex(p => p.name === key)] = value
  }
  const request = await buildRequest('POST','/v1/images/generations',params,values)
  assert.equal(request.headers['x-session-page'], 'test')
  assert.equal(JSON.parse(request.body).stylize, 0)
  assert.equal(JSON.parse(request.body).async, false)
})

test('调试窗口在响应结束前收到 SSE，UTF-8 跨块无损，二进制不经过文本解码', async () => {
  const handlers = {}, sender = { send: (...args) => events.push(args) }, events = []
  let stream
  let response = new Response(new ReadableStream({ start(c) { stream = c } }), { headers: { 'content-type':'text/event-stream' } })
  const { registerHttpDebug } = load('electron/ipc/plugin-http-debug.ts', {
    electron: { BrowserWindow: class { webContents = sender; on() {} loadFile() {} }, ipcMain: { handle(k, fn) { handlers[k] = fn } } },
    'node:path': await import('node:path'),
    '../services/plugin-gateway': { pluginGateway: { onChange() {}, debugPath() { return '/test' } } },
    '../services/store': { getSessionApiSettings: () => ({ port: 19100 }) }
  }, { __dirname: '.', process: { env: {} }, fetch: async () => response })
  registerHttpDebug()()
  const send = () => handlers['plugin:http-send']({ sender }, { method:'GET', requestId:7 })
  const result = send()
  const bytes = new TextEncoder().encode('data: 你好\n\n')
  stream.enqueue(bytes.slice(0,7))
  stream.enqueue(bytes.slice(7))
  await new Promise(resolve => setImmediate(resolve))
  stream.close()
  assert.equal((await result).text, 'data: 你好\n\n')
  assert.equal(events.filter(([name,id]) => name === 'on:plugin-http-stream' && id === 7).map(e=>e[2]).join(''), 'data: 你好\n\n')
  response = new Response(new Uint8Array([255,0,1]), {headers:{'content-type':'audio/mpeg'}})
  assert.deepEqual([...(await send()).bytes], [255,0,1])
})

test('图片回退只读已注册的图片路由，携带当前账号且不取消正在进行的请求', async () => {
  const handlers = {}, sender = {}, calls = []
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const id = 'sessionbox.image'
  pluginGateway.route(id, 'POST', '/draw', () => {}, { imageRoute: '/file/:id/:index' })
  pluginGateway.route(id, 'GET', '/file/:id/:index', () => {})
  const { registerHttpDebug } = load('electron/ipc/plugin-http-debug.ts', {
    electron: { BrowserWindow: class { webContents = sender; on() {} loadFile() {} }, ipcMain: { handle(k, fn) { handlers[k] = fn } } },
    'node:path': await import('node:path'),
    '../services/plugin-gateway': { pluginGateway },
    '../services/store': { getSessionApiSettings: () => ({ port: 19100 }) }
  }, { __dirname: '.', process: { env: {} }, fetch: async (url, opts) => {
    calls.push([url,new Headers(opts.headers).get('x-session-page')])
    return new Response(new Uint8Array([1]),{ headers:{ 'content-type':'image/png' } })
  } })
  registerHttpDebug(async () => 'a')()
  const read = (page, job) => handlers['plugin:http-image']({ sender }, id, 'POST /draw', page, job, 0)
  await assert.rejects(async () => read('b','job'))
  await assert.rejects(async () => read('a','../other'))
  assert.deepEqual([...(await read('a','job')).bytes], [1])
  assert.deepEqual(calls, [['http://127.0.0.1:19100/api/image/file/job/0?preview=1','a']])
})

test('抖音所有业务参数都有可直接发送的默认值，账号沿用当前选择', async () => {
  const { createRequire } = await import('node:module')
  const plugin = createRequire(import.meta.url)('../../resources/plugins/douyin-api/main.js')
  let routes
  plugin.activate({ http: { mount(factory) { routes = factory({}) } } })
  const { initialValues, buildRequest } = load('src/lib/http-form.ts')
  const sample = routes['GET /v1/detail'].params.find(p => p.name === 'aweme_id').default
  assert.match(sample, /^\d{19}$/)
  for (const [key, { params }] of Object.entries(routes)) {
    const [method, path] = key.split(' ')
    const values = initialValues(params)
    for (const [i, field] of params.entries()) {
      if (field.name === 'x-session-page') values[i] = 'selected-page'
      else assert.ok(values[i] !== '' && values[i] != null, key + ' ' + field.name)
      if (field.name === 'sec_user_id') assert.equal(values[i], 'self')
    }
    const request = await buildRequest(method, path, params, values)
    if (method === 'POST') {
      assert.equal(request.headers['x-session-page'], 'selected-page')
      assert.deepEqual(JSON.parse(request.body), path.endsWith('/cancel') ? { aweme_ids: [sample] } : { aweme_id: sample })
    }
  }
})

test('预览保留完整 JSON 树和媒体，非 JSON 及事件流沿用原预览', () => {
  const { parsePreview } = load('src/lib/http-preview.ts')
  for (const item of [{ data: [{ video_url: 'https://cdn.test/v' }] }, [1, false, null], null, false, 0, '文字']) {
    const result = parsePreview(JSON.stringify(item), 'application/json', '/')
    assert.deepEqual(result.json, item)
    if (item?.data) assert.equal(result.media[0].kind, 'video')
  }
  assert.equal(parsePreview('{"a":1}', 'text/plain', '/').json.a, 1)
  assert.equal(parsePreview('{', 'application/json', '/').json, undefined)
  assert.equal(parsePreview('data: {"x":1}\n\n', 'text/event-stream', '/').json, undefined)
})
