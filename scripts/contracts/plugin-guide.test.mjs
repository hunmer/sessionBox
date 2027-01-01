import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { load } from './load.mjs'

test('接入 AI 仅允许调试窗口，使用实时路由与端口导出文档，不覆盖已有文件或导出密钥', async t => {
  const downloads = await mkdtemp(join(tmpdir(), 'plugin-guide-'))
  t.after(() => rm(downloads, { recursive: true, force: true }))
  const guide = load('electron/services/plugin-http-guide.ts', {
    'node:fs/promises': await import('node:fs/promises'), 'node:path': await import('node:path')
  })
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const handlers = {}, sender = { send() {} }, id = 'sessionbox.demo'
  let prompt
  const { registerHttpDebug } = load('electron/ipc/plugin-http-debug.ts', {
    electron: {
      BrowserWindow: class { webContents = sender; on() {} loadFile() {} },
      ipcMain: { handle(k, fn) { handlers[k] = fn } },
      app: { getPath(name) { assert.equal(name, 'downloads'); return downloads } },
      clipboard: { writeText(text) { prompt = text } }
    },
    'node:path': await import('node:path'),
    '../services/plugin-http-guide': guide,
    '../services/plugin-gateway': { pluginGateway },
    '../services/store': { getSessionApiSettings: () => ({port: 19876,token:'secret-token'}) }
  }, { __dirname: '.', process: { env: {} } })
  pluginGateway.route(id, 'GET', '/health', () => {})
  const open = registerHttpDebug()
  const exportDoc = event => handlers['plugin:http-guide'](event, id, 'download')
  await assert.rejects(exportDoc({ sender:{} }), /仅限/)
  open()
  await handlers['plugin:http-guide']({sender}, id, 'prompt')
  assert.ok(prompt.includes('http://127.0.0.1:19876/docs/demo/api.md'))
  assert.deepEqual(await readdir(downloads), [])
  await handlers['plugin:http-guide']({sender}, id, 'link')
  assert.equal(prompt, 'http://127.0.0.1:19876/docs/demo/openapi.json')
  const first = await exportDoc({sender})
  assert.equal(prompt, 'http://127.0.0.1:19876/docs/demo/openapi.json')
  await handlers['plugin:http-guide']({sender}, id, 'prompt')
  const copied = prompt
  pluginGateway.route(id, 'POST', '/draw', () => {}, {description:'生成图片',params:[
    {name:'prompt',type:'string',required:true,example:'星空'},
    {name:'n',type:'integer',default:1,min:1,max:4},
    {name:'Authorization',type:'string',in:'header',example:'secret-token'},
    {name:'images',type:'array',items:{type:'string'}},
    {name:'messages',type:'array',required:true,items:{type:'object',fields:[{name:'content',type:'string',required:true}]}}
  ]})
  const second = await exportDoc({sender})
  assert.notEqual(first,second)
  assert.equal(prompt, copied)
  assert.ok(!prompt.includes(downloads))
  assert.ok(prompt.includes('http://127.0.0.1:19876/docs/demo/openapi.json'))
  assert.ok(prompt.includes('http://127.0.0.1:19876/docs/demo/api.md'))
  const readSpec = async file => JSON.parse(await readFile(file.replace(/\.md$/, '.openapi.json'), 'utf8'))
  assert.ok(!(await readSpec(first)).paths['/draw'])
  assert.ok((await readSpec(second)).paths['/draw'].post)
  assert.ok(prompt.includes('http://127.0.0.1:19876/api/demo'))
  assert.doesNotMatch(await readFile(first,'utf8'), /POST \/draw/)
  const doc = await readFile(second,'utf8')
  for (const value of ['POST /draw','生成图片','星空','messages[].content','integer','Authorization','GET /health']) assert.ok(doc.includes(value),value)
  assert.doesNotMatch(doc + prompt,/secret-token/)
  const body = JSON.parse(doc.split('```json\n')[1].split('\n```')[0])
  assert.deepEqual(body,{prompt:'星空',n:1,messages:[{content:'<content>'}]})
})

test('SessionBox 在线文档实时反映路由、字段和停用状态，不信任 Host，不执行插件接口', async t => {
  const guide = load('electron/services/plugin-http-guide.ts')
  const { pluginGateway } = load('electron/services/plugin-gateway.ts')
  const { startSessionApiServer } = load('electron/services/session-service.ts', {
    'node:http': await import('node:http'), 'node:url': await import('node:url'),
    './plugin-gateway': { pluginGateway }, './plugin-http-guide': guide
  })
  const server = startSessionApiServer(0, 'private-token')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const base = 'http://127.0.0.1:' + server.address().port
  const url = base + '/docs/demo/openapi.json'
  const id = 'sessionbox.demo'
  const handler = () => assert.fail('读取文档不能调用业务接口')
  pluginGateway.route(id, 'POST', '/jobs/:id', handler, { params: [
    {name:'Authorization', type:'string', in:'header', example:'private-token'},
    {name:'limit', type:'integer', in:'query', min:1, max:5, default:2},
    {name:'images', type:'array', required:true, items:{type:'string'}},
    {name:'note', type:'object', fields:[{name:'text',type:'string',required:true}]}
  ] })
  const response = await fetch(url)
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-type'), /application\/json/)
  const doc = await response.json()
  assert.equal(doc.openapi,'3.0.3')
  assert.equal(doc.servers[0].url,base + '/api/demo')
  assert.doesNotMatch(JSON.stringify(doc),/private-token/)
  const post = doc.paths['/jobs/{id}'].post
  assert.ok(post.operationId)
  assert.ok(post.parameters.find(p => p.in === 'path' && p.name === 'id').required)
  assert.equal(post.parameters.find(p => p.name === 'limit').schema.maximum,5)
  assert.ok(post.security)
  const body = post.requestBody.content['application/json'].schema
  assert.deepEqual(body.required,['images'])
  assert.equal(body.properties.images.items.type,'string')
  assert.deepEqual(body.properties.note.required,['text'])
  pluginGateway.route(id, 'POST','/upload',handler,{params:[{name:'file',type:'file',required:true}]})
  const upload = (await (await fetch(url)).json()).paths['/upload'].post
  assert.equal(upload.requestBody.content['multipart/form-data'].schema.properties.file.format,'binary')
  assert.match(await (await fetch(base+'/docs/demo/api.md')).text(),/POST \/upload/)
  assert.equal((await fetch(base+'/api/v1/pages')).status,401)
  pluginGateway.unregister(id)
  assert.equal((await fetch(url)).status,404)
})
