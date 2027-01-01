import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { load } from './load.mjs'

const plugin = createRequire(import.meta.url)('../../resources/plugins/midjourney-api/main.js')
let routes
plugin.activate({ http: { mount(factory) { routes = factory({}) } } })
const { form, params } = routes['POST /v1/images/generations']
const workflow = () => {
  const task = load('shared/http-task.ts')
  return { ...task, ...load('src/lib/http-workflow.ts', { '../../shared/http-task': task }) }
}

test('生图声明复用已注册路由，权重随参考图联动，隐藏字段不提交，普通接口保持同步默认', () => {
  assert.ok(routes['GET ' + form.task.path])
  assert.ok(routes['GET ' + form.history.path])
  for (const name of ['image','style','omni']) {
    const key = name + '_url'
    assert.ok(routes['POST ' + form.uploads[key].path])
    const { linkedValues } = workflow()
    const input = params.map(p => p.name === name + '_weight' ? 0 : p.default)
    const idx = params.findIndex(p => p.name === name + '_weight')
    assert.equal(linkedValues(form,params,input)[idx], undefined)
    input[params.findIndex(p => p.name === key)] = 'https://test/a'
    const values = linkedValues(form,params,input)
    assert.equal(values[idx],0)
    assert.equal(values[params.findIndex(p=>p.name==='async')],true)
    assert.equal(input[params.findIndex(p=>p.name==='async')],false)
  }
})

test('上传校验文件类型和体积，使用声明的 JSON 字段并解析结果', async () => {
  const { uploadImage } = workflow()
  const config = form.uploads.image_url
  const file = {type:'image/png', size:100}
  let calls=0
  const send = async (path,body) => {
    calls++
    assert.equal(path,'/v1/images/uploads')
    assert.ok(body.image.startsWith('data:image/png'))
    return { status:200,text:'{"url":"https://s.mj.run/a"}' }
  }
  const read = async () => 'data:image/png;base64,YWJj'
  await assert.rejects(uploadImage(config,{...file,type:'text/html'},send,read))
  await assert.rejects(uploadImage(config,{...file,size:13*1024**2},send,read))
  assert.equal(await uploadImage(config,file,send,read),'https://s.mj.run/a')
  assert.equal(calls,1)
})

test('异步任务容忍初始未找到，更新实际进度，完成后停止，取消等待不再发请求', async () => {
  const { pollTask } = workflow()
  const task={...form.task,intervalMs:1}
  const state=[]
  const results=[{status:404}, {status:200,text:'{"status":"running","progress":42}'},{status:200,text:'{"status":"completed","data":[]}'}]
  const controller = new AbortController()
  const result = await pollTask(task,'job-1',async path=>{
    assert.equal(path,'/v1/images/jobs/job-1')
    return results.shift()
  }, (status,percent)=>state.push([status,percent]), controller.signal)
  assert.equal(result.status,200)
  assert.deepEqual(state,[['running',42],['completed',undefined]])
  const pending = pollTask(task,'job-2',async()=>assert.fail('取消后不应继续请求'),()=>{},controller.signal)
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await assert.rejects(pollTask(task,'job-3',async()=>({status:200,text:'{"status":"failed"}'}),()=>{},new AbortController().signal), /failed/)
})

test('历史按账号分开，任务去重、限量并保留最近更新', () => {
  const { historyKey, mergeHistory } = workflow()
  assert.notEqual(historyKey('p','route','a'),historyKey('p','route','b'))
  const items = mergeHistory([{id:'b'},{id:'a'}],{id:'a',status:'completed'},2)
  assert.deepEqual(items.map(i=>i.id),['a','b'])
  assert.deepEqual(mergeHistory(items,{id:'c'},2).map(i=>i.id),['c','a'])
})

test('MJ 仅使用统一生图表单，保留编辑 API，不注册旧编辑器', () => {
  const info = createRequire(import.meta.url)('../../resources/plugins/midjourney-api/info.json')
  assert.deepEqual(info.defaultBehavior, { type: 'httpDebug' })
  assert.equal(form.workbenchLabel, undefined)
  assert.equal(routes['GET /'], undefined)
  assert.equal(routes['GET /editor.js'], undefined)
  assert.ok(routes['POST /v1/images/edits'])
})
