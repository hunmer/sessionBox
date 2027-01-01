import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'

test('后台任务按账号限流、先进先出、独立停止，复用参数仅保留声明字段', async () => {
  const { createTaskQueue } = load('electron/services/plugin-task-queue.ts', {
    '../../shared/http-task': load('shared/http-task.ts')
  })
  const calls = []
  const releases = {}
  const polling = Object.fromEntries(['a', 'b', 'c', 'e'].map(id => [id, Promise.withResolvers()]))
  const queue = createTaskQueue(async (scope, path, body) => {
    if (body) {
      const {prompt} = JSON.parse(body)
      calls.push([scope.page, prompt])
      return {status:202,text:JSON.stringify({id:prompt})}
    }
    const id = path.split('/').pop()
    return new Promise(resolve => {
      releases[id] = () => resolve({status:200,text:'{"status":"completed"}'})
      polling[id].resolve()
    })
  }, () => {})
  const scope = {pluginId:'p',page:'A',route:'POST /draw'}
  const form = { task:{path:'/jobs/:id',concurrency:2,intervalMs:1,submit:{async:true},success:['completed'],failure:['failed']},
    history:{limit:10,reuse:['prompt','images']} }
  const submit = (prompt,page='A')=>queue.add({...scope,page},form,JSON.stringify({prompt,images:['https://img/test'],token:'secret'}))
  const first = submit('a')
  const second = submit('b')
  const third = submit('c')
  const fourth = submit('d')
  submit('e','B')
  await Promise.all([polling.a.promise, polling.b.promise, polling.e.promise])
  assert.deepEqual(calls,[['A','a'],['A','b'],['B','e']])
  assert.equal(queue.list(scope).length,4)
  assert.deepEqual(queue.list(scope).find(x=>x.id===first).params,{prompt:'a',images:['https://img/test']})
  queue.stop(scope,fourth)
  releases.b()
  await polling.c.promise
  assert.deepEqual(calls.at(-1),['A','c'])
  assert.equal(queue.list(scope).find(x=>x.id===second).status,'completed')
  assert.equal(queue.list(scope).find(x=>x.id===fourth).active,false)
  assert.equal(queue.list(scope).find(x=>x.id===third).remoteId,'c')
  releases.a(); releases.c(); releases.e()
})
