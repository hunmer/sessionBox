import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { createServer } from '../server.mjs'

async function setup(t, options = {}) {
  const calls = []
  const job = { id: 'job-1', current_status: 'completed', batch_size: 2, full_command: 'sun' }
  const bridge = {
    listPages: async () => [{ id: 'p', url: 'https://www.midjourney.com/imagine', open: true }],
    execute: async (id, code) => {
      assert.equal(id, 'p')
      return runInNewContext(code, {
        location: { origin: options.origin || 'https://www.midjourney.com', pathname: '/imagine' },
        document: { getElementById: () => ({ textContent: JSON.stringify({
          initialUserInfo: { status: 'authenticated', firebase: { id: 'viewer' } }
        }) }) },
        URLSearchParams, AbortSignal,
        fetch: async (url, init) => {
          assert.equal(init.headers['X-CSRF-Protection'], '1')
          const body = init.body && JSON.parse(init.body)
          calls.push({ url, body })
          if (url === '/api/user-gen_settings') return Response.json({ speed: 'fast', visibility: 'stealth' })
          if (url === '/api/submit-jobs') return Response.json(options.submit || { success: [{ job_id: job.id }] })
          if (url === '/api/job-status') return Response.json([{ ...job, current_status: options.status || (calls.length === 3 ? 'running' : 'completed') }])
          if (url === '/api/imagine?user_id=viewer&page_size=10') return Response.json({ data: [job] })
          throw Error(url)
        }
      })
    }
  }
  const server = createServer({ bridge, interval: 1, log() {} })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const request = (path, body) => fetch('http://127.0.0.1:' + server.address().port + '/v1/' + path,
    body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { calls, request }
}

test('提交一次，沿用隐私设置，轮询至完成', async t => {
  const { calls, request } = await setup(t)
  const prompt = "sun');throw Error()//"
  const res = await request('images/generations', { prompt, size: '1024x768', n: 1 })
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).data, [{ url: 'https://cdn.midjourney.com/job-1/0_0.png' }])
  assert.equal(calls.length, 4)
  assert.equal(calls[1].body.prompt, prompt + ' --ar 4:3')
  assert.deepEqual(calls[1].body.f, { mode: 'fast', private: true })
  assert.equal(calls[1].body.channelId, 'singleplayer_viewer')
  assert.deepEqual(calls[2].body.jobIds, ['job-1'])
})

test('历史及单任务查询', async t => {
  const { request } = await setup(t)
  assert.equal((await (await request('images/history?limit=10')).json()).data[0].id, 'job-1')
  assert.equal((await (await request('images/jobs/job-1')).json()).data.length, 2)
})

test('拒绝错误参数、错误账号和已跳转页面', async t => {
  const { request, calls } = await setup(t, { origin: 'https://www.midjourney.com.invalid' })
  for (const body of [{}, { prompt: 'x', n: 0 }, { prompt: 'x', page_id: 'other' }])
    assert.equal((await request('images/generations', body)).status, 400)
  assert.equal((await request('images/generations', { prompt: 'x' })).status, 401)
  assert.equal(calls.length, 0)
})

test('提交失败不重试', async t => {
  const { request, calls } = await setup(t, { submit: { success: [], failure: [{ message: 'failed' }] } })
  assert.equal((await request('images/generations', { prompt: 'x' })).status, 502)
  assert.equal(calls.length, 2)
})

test('任务失败立即终止轮询', async t => {
  const { request, calls } = await setup(t, { status: 'error' })
  const res = await request('images/generations', { prompt: 'x' })
  assert.equal(res.status, 502)
  assert.match((await res.json()).error.message, /job-1/)
  assert.equal(calls.length, 3)
})
