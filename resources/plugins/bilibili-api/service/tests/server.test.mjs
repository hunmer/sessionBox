import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { startTestServer } from '../../../_shared/server-kit.mjs'
import { createRoutes } from '../server.mjs'

const origin = 'https://www.bilibili.com'
const account = { id: 'a', open: true, currentUrl: origin + '/', name: '账号 A' }
const headers = { 'x-session-page': account.id }
const nav = {
  isLogin: true, mid: 42, uname: '测试', face: 'avatar',
  wbi_img: {
    img_url: 'https://example.org/' + '0123456789abcdef'.repeat(2) + '.png',
    sub_url: 'https://example.org/' + 'fedcba9876543210'.repeat(2) + '.png'
  }
}

async function fixture(t, replies = {}, options = {}) {
  const calls = []
  const bridge = {
    listPages: async () => options.pages || [account],
    execute: (page, code) => runInNewContext(code, {
      location: { origin: options.origin || origin },
      document: { cookie: options.cookie ?? 'other=1; bili_jct=test-token' },
      URLSearchParams, AbortSignal, FormData,
      async fetch(path, init) {
        const url = new URL(path)
        const form = init.body instanceof FormData ? init.body : new URLSearchParams(init.body)
        calls.push({ page, url, init, form: Object.fromEntries(form) })
        const reply = replies[url.pathname] ?? (url.pathname === '/x/web-interface/nav' ? nav : undefined)
        assert.notEqual(reply, undefined, url.pathname)
        const data = typeof reply === 'function' ? reply(url.searchParams) : reply
        return data instanceof Response ? data : Response.json({ code: 0, data })
      }
    })
  }
  const server = await startTestServer(createRoutes, { bridge, log() {} })
  t.after(server.close)
  async function send(path, status = 200, body, extra = {}) {
    const response = await fetch('http://127.0.0.1:' + server.port + '/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body)
    })
    const text = await response.text()
    assert.equal(response.status, status, text)
    assert.ok(!text.includes('test-token'))
    return text && JSON.parse(text)
  }
  return { send, calls }
}

const folders = '/x/v3/fav/folder/created/list-all'
const folder = { id: 56, mid: 42, title: '电影', media_count: 12, intro: '简介', cover: 'cover' }

test('选择 B 站账号，按本人 UID 查收藏夹并读取一页收藏', async t => {
  const { send, calls } = await fixture(t, {
    [folders]: { list: [folder] },
    '/x/v3/fav/resource/list': { info: folder, has_more: true,
      medias: [{ id: 7, type: 2, bv_id: 'BV1xx411c7mD', upper: { mid: 123 } }] }
  })
  assert.equal((await send('sessionbox/pages')).pages[0].id, 'a')
  assert.equal((await send('sessionbox/account')).nickname, '测试')
  assert.equal((await send('folders')).folders[0].media_id, '56')
  assert.equal(calls.at(-1).url.searchParams.get('up_mid'), '42')
  const result = await send('favorites?media_id=56&pn=2&ps=3')
  assert.equal(result.items[0].resource, '7:2')
  assert.equal(result.items[0].bvid, 'BV1xx411c7mD')
  assert.equal(result.total, 12)
  assert.equal(result.has_more, true)
  const { url, init } = calls.at(-1)
  assert.equal(url.origin, 'https://api.bilibili.com')
  assert.equal(url.searchParams.get('pn'), '2')
  assert.equal(url.searchParams.get('ps'), '3')
  assert.equal(init.credentials, 'include')
})

test('关注分页和 UP 主投稿，签名与 FavAPI 同一组输入一致', async t => {
  t.mock.method(Date, 'now', () => 1700000000000)
  const { send, calls } = await fixture(t, {
    '/x/relation/followings': { list: [{ mid: 42, uname: 'UP' }], total: 2 },
    '/x/space/wbi/arc/search': {
      list: { vlist: [{ bvid: 'BV1xx411c7mD', length: '1:02:03' }] }, page: { count: 31 }
    }
  })
  const list = await send('following?mid=7&ps=1')
  assert.equal(list.has_more, true)
  assert.equal(list.items[0].mid, '42')
  assert.equal(calls[0].url.searchParams.get('vmid'), '7')
  const posts = await send('posts?pn=2&order=click')
  assert.equal(posts.has_more, false)
  assert.equal(posts.items[0].duration, 3723)
  assert.equal(calls.length, 3)
  assert.equal(calls.at(-1).url.searchParams.get('w_rid'), '375a2bea94a36f0a420812421438855e')
})

test('视频选择分 P，MP4 回退、去重，DASH 按画质选编码和音轨', async t => {
  const { send, calls } = await fixture(t, {
    '/x/web-interface/view': { pages: [{ cid: 11, page: 1 }, { cid: 12, page: 2 }] },
    '/x/player/wbi/playurl': params => {
      if (params.get('fnval') === '16') return { dash: {
        video: [
          { id: 80, codecs: 'hev1', base_url: 'https://test/h' },
          { id: 80, codecs: 'avc1', baseUrl: 'https://test/v' }
        ],
        audio: [{ bandwidth: 10, base_url: 'https://test/low' }, { bandwidth: 20, baseUrl: 'https://test/a' }]
      } }
      if (params.get('qn') === '64') return {}
      return { quality: 16, durl: [{ url: 'https://test/file', backup_url: ['https://test/file'] }] }
    }
  })
  const result = await send('detail?bvid=BV1xx411c7mD&page=2')
  assert.equal(result.cid, '12')
  assert.deepEqual(result.links.map(l => l.url), ['https://test/file', 'https://test/v'])
  assert.equal(result.links[1].audio_url, 'https://test/a')
  for (const { url } of calls.slice(2)) {
    assert.equal(url.searchParams.get('cid'), '12')
    assert.ok(url.searchParams.has('w_rid'))
  }
  await send('detail?bvid=BV1xx411c7mD&page=3', 400)
})

test('批量取消只发一次，保留资源类型，去重且仅在页面内填入 CSRF', async t => {
  const { send, calls } = await fixture(t, { '/x/v3/fav/resource/batch-del': {} })
  const body = { media_id: '56', resources: ['7:2', '7:2', '8:12'], csrf: 'ignored' }
  await send('favorites/cancel', 400, body)
  await send('favorites/cancel', 400, { ...body, resources: ['7:2,8:2'] }, headers)
  await send('favorites/cancel', 400, { ...body, resources: Array(21).fill('7:2') }, headers)
  const result = await send('favorites/cancel', 200, body, headers)
  assert.deepEqual(result.canceled, ['7:2', '8:12'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(calls[0].form, { media_id: '56', resources: '7:2,8:12', platform: 'web', csrf: 'test-token' })
})

test('收藏夹管理校验归属和标题，保留封面和简介，删除使用 multipart', async t => {
  const { send, calls } = await fixture(t, {
    [folders]: { list: [{ id: 56, title: '电影', media_count: 12 }, { id: 99, title: '默认收藏夹' }] },
    '/x/v3/fav/resource/list': params => ({
      info: params.get('media_id') === '56' ? folder : { ...folder, id: 88, mid: 123 }
    }),
    '/x/v3/fav/folder/add': { id: 56 }, '/x/v3/fav/folder/edit': {}, '/x/v3/fav/folder/del': {}
  })
  const body = { media_id: '56', title: '电影', privacy: 1 }
  assert.equal((await send('folders/add', 200, body, headers)).media_id, '56')
  await send('folders/edit', 400, { ...body, privacy: 2 }, headers)
  await send('folders/edit', 404, { ...body, media_id: '88' }, headers)
  await send('folders/edit', 200, body, headers)
  assert.equal(calls.at(-1).form.cover, 'cover')
  assert.equal(calls.at(-1).form.intro, '简介')
  await send('folders/delete', 400, { media_id: '99', title: '默认收藏夹' }, headers)
  await send('folders/delete', 400, { ...body, title: '错误' }, headers)
  await send('folders/delete', 200, body, headers)
  assert.equal(calls.filter(c => c.init.method === 'POST').length, 3)
  assert.ok(calls.at(-1).init.body instanceof FormData)
  assert.equal(calls.at(-1).form.media_ids, '56')
})

test('未取得收藏夹原始封面或简介时不提交编辑', async t => {
  const { send, calls } = await fixture(t, {
    '/x/v3/fav/resource/list': { info: { id: 56, mid: 42, title: '电影' } }
  })
  await send('folders/edit', 502, { media_id: '56', title: '新标题', privacy: 1 }, headers)
  assert.ok(calls.every(call => call.init.method === 'GET'))
})

test('拒绝多账号歧义、外站来源、错误页面及缺失凭据', async t => {
  const other = { ...account, id: 'b', currentUrl: 'https://space.bilibili.com/42' }
  const { send, calls } = await fixture(t, {}, { pages: [account, other], cookie: '' })
  await send('folders', 409)
  await send('folders', 403, undefined, { origin: 'https://other.test' })
  await send('folders/add', 401, { title: '测试', privacy: 1 }, headers)
  await send('favorites?media_id=abc', 400, undefined, headers)
  await send('posts?ps=31', 400, undefined, headers)
  assert.equal(calls.length, 0)
  await send('sessionbox/account', 200, undefined, { 'x-session-page': 'b' })
  assert.equal(calls[0].page, 'b')
  const moved = await fixture(t, {}, { origin: origin + '.other.test' })
  await moved.send('sessionbox/account', 409)
  assert.equal(moved.calls.length, 0)
})

test('未登录和站点异常响应不会被当作空列表', async t => {
  const { send } = await fixture(t, {
    '/x/web-interface/nav': Response.json({ code: -101, data: { wbi_img: nav.wbi_img } }),
    [folders]: new Response('<html>验证</html>'),
    '/x/relation/followings': Response.json({ code: -403 })
  })
  await send('folders', 401)
  await send('folders?mid=1', 502)
  await send('following?mid=1', 502)
})

test('可选 DASH 流要求登录时仍返回可用的 MP4', async t => {
  const { send } = await fixture(t, {
    '/x/web-interface/view': { cid: 7 },
    '/x/player/wbi/playurl': params => params.get('fnval') === '16'
      ? Response.json({ code: -101 })
      : { durl: [{ url: 'https://test/video' }] }
  })
  const result = await send('detail?bvid=BV1xx411c7mD')
  assert.equal(result.links[0].url, 'https://test/video')
})

const analytics = '/x/web/data/'

test('创作中心概览按三组指标取值，保留零值、上一周期和更新日期', async t => {
  const { send, calls } = await fixture(t, {
    [analytics + 'v2/overview/stat/num']: q => [
      { play: 50, play_last: 36, visitor: 8, fan: -1, like: 0, log_date: 20270101 },
      { play: 0, like: 3, fav: 2, coin: 1, log_date: 20270101 },
      { play: 0, like: 0, dm: 0, comment: 1, share: 2, log_date: 20270101 }
    ][q.get('tab')]
  })
  const data = await send('analytics/overview?days=30')
  assert.equal(data.current.play, 50)
  assert.equal(data.current.fan, -1)
  assert.equal(data.previous.play, 36)
  assert.equal(data.current.like, 3)
  assert.equal(data.current.dm, 0)
  assert.equal(data.log_date, 20270101)
  assert.equal(calls.length, 3)
  for (const { url, init } of calls) {
    assert.equal(url.origin, 'https://member.bilibili.com')
    assert.equal(url.searchParams.get('period'), '1')
    assert.equal(init.credentials, 'include')
    assert.equal(init.method, 'GET')
  }
})

test('创作中心页面能查询稿件并按 BV 和 CID 读取播放、转粉及留存数据', async t => {
  const origin = 'https://member.bilibili.com'
  const bvid = 'BV1xx411c7mD'
  const { send, calls } = await fixture(t, {
    [analytics + 'archive/index']: { list: [{ bvid, videos: [{ cid: 12 }] }], pager: { total: 9 } },
    [analytics + 'archive_diagnose/play_analyze']: { viewer_assistant: { play: 40 } },
    [analytics + 'archive_diagnose/trans_fans_analyze']: { play_trans_fan: { total_new_attention_cnt: 2 } },
    [analytics + 'v2/archive/analyze/graph']: { quit_info: { full_play_ratio: 0.2 } }
  }, { pages: [{ ...account, currentUrl: origin + '/platform/home' }], origin })
  const list = await send('analytics/archives?pn=2&ps=5')
  assert.equal(list.items[0].bvid, bvid)
  assert.equal(list.has_more, false)
  assert.equal(calls[0].url.searchParams.get('scene'), 'article_analysis')
  const path = 'analytics/archive?bvid=' + bvid
  assert.equal((await send(path + '&section=play')).data.viewer_assistant.play, 40)
  assert.equal(calls.at(-1).url.searchParams.get('bvid'), bvid)
  assert.equal((await send(path + '&section=conversion')).data.play_trans_fan.total_new_attention_cnt, 2)
  assert.equal((await send('analytics/retention?cid=12')).data.quit_info.full_play_ratio, 0.2)
  assert.equal(calls.at(-1).url.searchParams.get('cid'), '12')
})

test('数据分析只接受固定查询，拒绝未知指标、非法页码、外部来源和路径', async t => {
  const { send, calls } = await fixture(t)
  for (const path of ['overview?days=31', 'archives?ps=21', 'archive?bvid=123',
    'archive?bvid=BV1xx411c7mD&section=../other', 'trend?metric=unknown', 'fans?days=all',
    'report?period=bad', 'retention?cid=0', 'compare?size=11']) {
    await send('analytics/' + path, 400)
  }
  await send('analytics/overview', 403, undefined, { origin: 'https://example.com' })
  assert.equal(calls.length, 0)
})

test('粉丝画像、趋势与周月报映射站点参数，专栏没有数据时返回空列表', async t => {
  const { send, calls } = await fixture(t, {
    [analytics + 'v3/fans/stat/portrayal']: { fans_age: {} },
    [analytics + 'v3/fans/stat/graph']: { list: [{ date: 20270101 }] },
    [analytics + 'v2/account_diagnose/attention_analyze']: { net_attention_cnt: { amount: 12 } },
    [analytics + 'article/thirty']: Response.json({ code: 0, data: null })
  })
  await send('analytics/fans/profile?group=follow')
  assert.equal(calls.at(-1).url.searchParams.get('type'), 'follow')
  const trend = await send('analytics/fans/trend?metric=active&days=1')
  assert.equal(trend.data.list.length, 1)
  assert.equal(calls.at(-1).url.searchParams.get('period'), '-1')
  const report = await send('analytics/report?period=30d&section=fans')
  assert.equal(report.data.net_attention_cnt.amount, 12)
  assert.equal(calls.at(-1).url.searchParams.get('period'), '2')
  assert.deepEqual((await send('analytics/articles?section=trend&metric=fav')).data, [])
  assert.equal(calls.at(-1).url.searchParams.get('type'), '5')
})

test('收益只接受页面支持的 7 天和 30 天，避免 90 天被站点静默改为 30 天', async t => {
  const { send, calls } = await fixture(t, {
    [analytics + 'v3/overview/elec/num']: { all_total: 0 },
    [analytics + 'v3/overview/elec/graph']: { list: Array(7).fill({ total_inc: 0 }) }
  })
  await send('analytics/income?days=90', 400)
  assert.equal(calls.length, 0)
  const result = await send('analytics/income?days=7&metric=custom')
  assert.equal(result.trend.length, 7)
  assert.equal(calls[0].url.searchParams.get('period'), '0')
  assert.equal(calls[1].url.searchParams.get('typ'), '2')
})
