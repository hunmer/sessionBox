import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { createServer } from '../server.mjs'

async function setup(t, options = {}) {
  const calls = []
  const job = { id: 'job-1', current_status: 'completed', batch_size: 2, full_command: options.prompt || 'sun' }
  const bridge = {
    listPages: async () => [{ id: 'p', url: 'https://www.midjourney.com/imagine', open: true }],
    execute: async (id, code) => {
      assert.equal(id, 'p')
      return runInNewContext(code, {
        location: { origin: options.origin || 'https://www.midjourney.com', pathname: '/imagine' },
        document: { createElement: () => ({
          toBlob: done => done(new Blob(['png'], { type: 'image/png' })),
          getContext: () => ({ drawImage: (_, ...args) => options.draw?.(args) }), toDataURL: () => 'data:image/webp;base64,dGVzdA=='
        }), getElementById: () => ({ textContent: JSON.stringify({
          initialUserInfo: { status: 'authenticated', firebase: { id: 'viewer' } }
        }) }) },
        Image: class {
          naturalWidth = 1200
          naturalHeight = 900
          async decode() { assert.match(this.src, /^https:\/\/cdn\.midjourney\.com\/job-1\/0_(1_640_N\.webp|0\.png)$/) }
        },
        URLSearchParams, AbortSignal, Blob, FormData, atob,
        createImageBitmap: async blob => {
          assert.equal(blob.type, 'image/png')
          return { width: 1200, height: 900, close() {} }
        },
        fetch: async (url, init) => {
          if (url === '/api/storage-upload-file?source=editor') {
            assert.equal(init.body.get('file').type, 'image/png')
            return Response.json({ shortUrl: 'https://s.mj.run/sample' })
          }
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
  assert.equal(calls[1].body.prompt, prompt + ' --ar 4:3 --v 9')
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

test('详细参数、参考图和异步任务', async t => {
  const { request, calls } = await setup(t)
  const res = await request('images/generations', { prompt: 'boat', version: '7', aspect_ratio: '3:2',
    image_url: 'https://example.org/a.png', stylize: 0, chaos: 4, raw: true, seed: 531, async: true })
  assert.equal(res.status, 202)
  assert.equal((await res.json()).id, 'job-1')
  assert.equal(calls[1].body.prompt, 'https://example.org/a.png boat --ar 3:2 --v 7 --s 0 --chaos 4 --seed 531 --raw')
  assert.equal(calls[1].body.metadata.imagePrompts, 1)
})

test('图片操作绑定原任务与选中图片', async t => {
  for (const [action, expected] of Object.entries({
    upscale: { strength: 'creative' }, vary: { strong: true },
    remix: { newPrompt: 'moon', strong: true }, zoom: { t: 'outpaint', zoomFactor: 75 },
    pan: { direction: 1, fraction: 0.5 }, reroll: { t: 'reroll' }
  })) {
    const { request, calls } = await setup(t)
    const res = await request('images/edits', { action, job_id: 'parent', index: 1, prompt: 'moon',
      strength: action === 'upscale' ? 'creative' : 'strong', direction: 'right', zoom: 1.5, async: true })
    assert.equal(res.status, 202)
    const payload = calls.find(c => c.url === '/api/submit-jobs').body
    for (const [k, v] of Object.entries({ t: action, id: 'parent', ...expected })) assert.equal(payload[k], v)
    if (action !== 'reroll') assert.equal(payload.index, 1)
  }
})

test('不合法参数不消耗额度', async t => {
  const { request, calls } = await setup(t)
  for (const body of [{ stylize: 1001 }, { seed: -1 }, { image_url: 'file:///x' }, { chaos: 101 }])
    assert.equal((await request('images/generations', { prompt: 'x', ...body })).status, 400)
  for (const body of [{ action: 'bad' }, { action: 'vary', index: 4 }, { action: 'remix' }])
    assert.equal((await request('images/edits', { job_id: 'parent', ...body })).status, 400)
  assert.equal(calls.length, 0)
})

test('提示词内参数优先，参考权重和速度传入网页', async t => {
  const { request, calls } = await setup(t)
  const res = await request('images/generations', {
    prompt: 'boat --v 7 --ar 4:3 --raw', aspect_ratio: '3:2', version: '6.1', raw: true,
    style_url: 'https://example.org/s.png', style_weight: 220,
    omni_url: 'https://example.org/o.png', omni_weight: 130, speed: 'relax', async: true
  })
  assert.equal(res.status, 202)
  assert.equal(calls[1].body.prompt, 'boat --v 7 --ar 4:3 --raw --sw 220 --ow 130 --sref https://example.org/s.png --oref https://example.org/o.png')
  assert.deepEqual(calls[1].body.f, { mode: 'relax', private: true })
})

test('异步查询展示未完成状态及空图片列表', async t => {
  const { request } = await setup(t, { status: 'running' })
  const job = await (await request('images/jobs/job-1')).json()
  assert.equal(job.status, 'running')
  assert.deepEqual(job.data, [])
})

test('上传拒绝非图片，画布只接受已上传的编辑素材', async t => {
  const { request, calls } = await setup(t)
  assert.equal((await request('images/uploads', { image: 'data:text/html;base64,YQ==' })).status, 400)
  assert.equal((await request('images/edits', { action: 'canvas', prompt: 'boat', edit_url: 'https://bad.invalid/a' })).status, 400)
  assert.equal(calls.length, 0)
})

test('透明画布按尺寸和新版模型发送编辑请求', async t => {
  const { request, calls } = await setup(t)
  const res = await request('images/edits', { action: 'canvas', prompt: 'boat --v 9 --ar 1:1', width: 1200,
    height: 900, edit_url: 'https://s.mj.run/sample', masked: true, async: true })
  assert.equal(res.status, 202)
  const payload = calls.at(-1).body
  assert.equal(payload.t, 'edit_diffusion')
  assert.equal(payload.imageWasEdited, true)
  assert.equal(payload.prompt, 'boat --v 8.2 --ar 4:3 --edit https://s.mj.run/sample')
})

test('页面无需 fetch data URL 即可上传本地画布', async t => {
  const { request } = await setup(t)
  const res = await request('images/uploads', { image: 'data:image/png;base64,iVBORw0KGgo=' })
  assert.deepEqual(await res.json(), { url: 'https://s.mj.run/sample', width: 1200, height: 900 })
})

test('从已登录页面读取预览，仅接受任务 ID 和有效索引', async t => {
  const { request } = await setup(t)
  const preview = await request('images/files/job-1/1?preview=1')
  assert.equal(preview.headers.get('content-type'), 'image/webp')
  assert.equal(await preview.text(), 'test')
  assert.equal((await request('images/files/job-1/42')).status, 404)
})

test('V9 定向扩图使用 V8.2 透明画布，左扩保留右侧原图', async t => {
  let rect
  const { request, calls } = await setup(t, { prompt:'boat --v 9', draw: args => { rect = args } })
  const res = await request('images/edits', { job_id:'job-1', action:'pan', direction:'left', prompt:'boats', async:true })
  assert.equal(res.status, 202)
  assert.ok(rect[0] > 0 && rect[1] < 8)
  const payload = calls.at(-1).body
  assert.equal(payload.t, 'edit_diffusion')
  assert.match(payload.prompt, /--v 8\.2 .*--edit https:\/\/s\.mj\.run\/sample/)
})

test('V8.1 缩放扩图居中放置源图', async t => {
  let rect
  const { request, calls } = await setup(t, { draw: args => { rect = args } })
  const res = await request('images/edits', { job_id:'job-1', action:'zoom', zoom:2, prompt:'boat --v 8.1', async:true })
  assert.equal(res.status, 202)
  assert.ok(rect[0] > 0 && rect[1] > 0)
  assert.match(calls.at(-1).body.prompt, /--v 8\.1 /)
})

test('多张构图和风格参考按顺序发送并分别统计数量', async t => {
  const { request, calls } = await setup(t)
  const images = ['https://example.org/a.png', 'https://example.org/b.png']
  const styles = ['https://example.org/c.png', 'https://example.org/d.png']
  const res = await request('images/generations', { prompt: 'lake', image_url: images, style_url: styles, async: true })
  assert.equal(res.status, 202)
  assert.equal(calls[1].body.prompt, images.join(' ') + ' lake --v 9 --sref ' + styles.join(' '))
  assert.equal(calls[1].body.metadata.imagePrompts, 2)
  assert.equal(calls[1].body.metadata.imageReferences, 2)
  assert.equal((await request('images/generations', {prompt:'lake', image_url:[...images,'file:///tmp/x']})).status, 400)
})

test('默认 V9 按顺序提交四张人物参考，旧版单图兼容 V7', async t => {
  const { request, calls } = await setup(t)
  const urls = [1, 2, 3, 4].map(i => 'https://s.mj.run/' + i)
  const generate = body => request('images/generations', { prompt: 'portrait', async: true, ...body })
  assert.equal((await generate({ edit_urls: urls })).status, 202)
  assert.equal(calls.at(-1).body.t, 'edit_diffusion')
  assert.equal(calls.at(-1).body.prompt, 'portrait --v 8.2 --edit ' + urls.join(' '))
  assert.equal(calls.at(-1).body.metadata.characterReferences, 4)
  await generate({ omni_url: urls[0] })
  assert.equal(calls.at(-1).body.prompt, 'portrait --v 7 --oref ' + urls[0])
  await generate({ version: '8.2', edit_urls: urls.slice(0, 1) })
  assert.equal(calls.at(-1).body.prompt, 'portrait --v 8.2 --edit ' + urls[0])
  const count = calls.length
  for (const body of [{ edit_urls: [...urls, urls[0]] }, { edit_urls: ['file:///tmp/a'] },
    { edit_urls: urls, version: '7' }, { edit_urls: urls, omni_url: urls[0] },
    { version: '9', omni_url: urls[0] }, { edit_urls: urls, tile: true }])
    assert.equal((await generate(body)).status, 400)
  assert.equal(calls.length, count)
})

test('提示词内 V9 多图参考也走网页的 V8.2 编辑模型', async t => {
  const { request, calls } = await setup(t)
  const prompt = 'portrait --version 9.0 --edit https://s.mj.run/a https://s.mj.run/b'
  const res = await request('images/generations', { prompt, async: true })
  assert.equal(res.status, 202)
  assert.equal(calls.at(-1).body.t, 'edit_diffusion')
  assert.equal(calls.at(-1).body.prompt, prompt.replace('--version 9.0', '--v 8.2'))
})
