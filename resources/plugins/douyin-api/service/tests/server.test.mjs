import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { startTestServer } from '../../../_shared/server-kit.mjs'
import { createRoutes } from '../server.mjs'

const origin = 'https://www.douyin.com'
const id = '7654321098765432101'
const account = { id: 'a', name: '账号 A', currentUrl: origin + '/user/self', open: true }

async function fixture(t, options = {}) {
  const calls = []
  const bridge = {
    listPages: async () => options.pages || [account],
    execute: (page, code) => runInNewContext(code, {
      location: { origin: options.origin || origin },
      navigator: { userAgent: 'Chrome/150.0.0.0' }, screen: {}, URLSearchParams, AbortSignal,
      async fetch(path, init) {
        const url = new URL(path, origin)
        const form = Object.fromEntries(new URLSearchParams(init.body))
        calls.push({ page, url, form, method: init.method, credentials: init.credentials })
        const result = options.reply?.(url.pathname, form) ?? { user: { sec_uid: 'MS4_test', nickname: '测试' } }
        return typeof result === 'string' ? new Response(result) : Response.json({ status_code: 0, ...result })
      }
    })
  }
  const server = await startTestServer(createRoutes, { bridge, log() {} })
  t.after(server.close)
  async function send(path, status = 200, body, headers = {}) {
    const response = await fetch('http://127.0.0.1:' + server.port + '/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
    })
    const text = await response.text()
    assert.equal(response.status, status, text)
    return text && JSON.parse(text)
  }
  return { send, calls }
}

test('收藏请求复用页面会话，游标和作品 ID 不损失精度', async t => {
  const { send, calls } = await fixture(t, {
    reply: () => '{"status_code":0,"cursor":7654321098765432101,"has_more":1,"total":2,"aweme_list":[{},{"aweme_id":7654321098765432101,"desc":" 标题\\n正文","video":{"origin_cover":{"url_list":["https://img.test/1"]}}}]}'
  })
  const result = await send('favorites?count=2&cursor=' + id)
  assert.equal(result.cursor, id)
  assert.equal(result.has_more, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].aweme_id, id)
  assert.equal(result.items[0].title, '标题')
  assert.equal(result.items[0].cover_url, 'https://img.test/1')
  assert.equal(calls[0].url.pathname, '/aweme/v1/web/aweme/listcollection/')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].credentials, 'include')
  assert.deepEqual(calls[0].form, { count: '2', cursor: id })
})

test('喜欢默认使用本人，作者作品、历史、关注和稍后再看按各自规则分页', async t => {
  const { send, calls } = await fixture(t, { reply: path => {
    if (path.includes('/profile/self/')) return undefined
    if (path.includes('/following/')) return { offset: 21, followings: [{ sec_uid: 'MS4_other' }] }
    if (path.includes('/watchlater/')) return { offset: 10, list_num: 12, items: [{ aweme_id: id }, {}] }
    return { max_cursor: 6, aweme_list: [{ aweme_id: id }] }
  } })
  assert.equal((await send('sessionbox/account')).nickname, '测试')
  assert.equal((await send('likes?cursor=5')).cursor, '6')
  assert.equal(calls.at(-1).url.searchParams.get('sec_user_id'), 'MS4_test')
  assert.equal(calls.at(-1).url.searchParams.get('max_cursor'), '5')
  const following = await send('following?cursor=1')
  assert.equal(following.cursor, '21')
  assert.equal(calls.at(-1).url.searchParams.get('offset'), '1')
  await send('posts?sec_user_id=' + following.items[0].sec_uid)
  assert.equal(calls.at(-1).url.searchParams.get('sec_user_id'), 'MS4_other')
  assert.equal(calls.at(-1).url.searchParams.get('count'), '18')
  await send('history?cursor=3')
  assert.equal(calls.at(-1).url.pathname, '/aweme/v1/web/history/read/')
  const watch = await send('watchlater?cursor=10')
  assert.equal(watch.cursor, '12')
  assert.equal(watch.total, 12)
  assert.equal(watch.items.length, 1)
  assert.equal(calls.at(-1).url.searchParams.has('count'), false)
})

test('多账号不猜测，跨站请求和切换到其他域名的页面不会执行抖音请求', async t => {
  const pages = [account, { ...account, id: 'b' }, { ...account, id: 'c', currentUrl: origin + '.example.org' }]
  const { send, calls } = await fixture(t, { pages })
  assert.deepEqual((await send('sessionbox/pages')).pages.map(p => p.id), ['a', 'b'])
  await send('favorites', 409)
  await send('favorites', 400, undefined, { 'x-session-page': 'c' })
  await send('favorites', 403, undefined, { origin: 'https://other.test' })
  await send('sessionbox/account', 200, undefined, { 'x-session-page': 'b' })
  assert.deepEqual(calls.map(c => c.page), ['b'])
  const changed = await fixture(t, { origin: 'https://other.test' })
  await changed.send('favorites', 409)
  assert.equal(changed.calls.length, 0)
})

test('详情去重视频码率，图文优先原图，作品缺失返回 404', async t => {
  const url = 'https://example.org/video'
  const { send } = await fixture(t, { reply: () => ({ aweme_detail: {
    aweme_id: id, video: { play_addr: { url_list: [url] },
      bit_rate: [{ play_addr: { url_list: [url, url + '2', 'file:///private'] } }] }
  } }) })
  assert.deepEqual((await send('detail?aweme_id=' + id)).data.map(link => link.url), [url, url + '2'])
  const note = await fixture(t, { reply: () => ({ aweme_detail: {
    aweme_id: id, images: [{ download_url_list: ['https://img.test/full'], url_list: ['https://img.test/thumb'] }]
  } }) })
  assert.deepEqual((await note.send('detail?aweme_id=' + id)).data, [{ type: 'image', url: 'https://img.test/full' }])
  const missing = await fixture(t)
  await missing.send('detail?aweme_id=1', 404)
})

test('写操作须选账号，参数错误不发请求，单条和批量使用相应表单', async t => {
  const target = { 'x-session-page': 'a' }
  let liked = 0
  const { send, calls } = await fixture(t, { reply: (path, form) => {
    if (path.endsWith('/commit/item/digg/')) {
      liked = Number(form.type)
      return { is_digg: 0 }
    }
    if (path.endsWith('/cancel/item/digg/multi/')) liked = 0
    if (path.endsWith('/aweme/detail/')) return { aweme_detail: { aweme_id: id, user_digged: liked } }
    return { collects_flag: false }
  } })
  await send('likes', 400, { aweme_id: id })
  await send('likes', 400, null, target)
  await send('likes', 400, { aweme_id: Number(id) }, target)
  await send('likes/cancel', 400, { aweme_ids: [id, 'bad'] }, target)
  await send('favorites/cancel', 400, { aweme_ids: Array(21).fill(id) }, target)
  await send('favorites?count=21', 400)
  await send('likes?cursor=-1', 400)
  assert.equal(calls.length, 0)
  await send('likes', 200, { aweme_id: id }, target)
  assert.deepEqual(calls[0].form, { aweme_id: id, item_type: '0', type: '1' })
  assert.equal((await send('detail?aweme_id=' + id)).user_digged, 1)
  await send('likes/cancel', 200, { aweme_ids: [id, id] }, target)
  assert.equal(calls.at(-2).form.item_type_map, JSON.stringify({ [id]: 0 }))
  assert.equal((await send('detail?aweme_id=' + id)).user_digged, 0)
  await send('favorites/cancel', 200, { aweme_ids: [id] }, target)
  assert.equal(calls.at(-1).form.action, '0')
  await send('favorites/cancel', 200, { aweme_ids: [id, '2'] }, target)
  assert.equal(calls.at(-1).form.aweme_ids, id + ',2')
  assert.deepEqual(JSON.parse(calls.at(-1).form.aweme_type_map), { [id]: 0, 2: 0 })
})

test('登录失效、异常响应和未确认的写入不会误报成功或重放', async t => {
  const replies = [{ status_code: 8 }, '<html>', { is_digg: 1 },
    { aweme_detail: { aweme_id: id, user_digged: 0 } }, { fatal_ids: [id] }]
  const { send, calls } = await fixture(t, { reply: () => replies.shift() })
  const target = { 'x-session-page': 'a' }
  await send('favorites', 401)
  await send('favorites', 502)
  await send('likes', 502, { aweme_id: id }, target)
  await send('likes/cancel', 502, { aweme_ids: [id] }, target)
  assert.equal(calls.length, 5)
  assert.equal(calls.filter(c => c.url.pathname.endsWith('/commit/item/digg/')).length, 1)
})

test('站点忽略 count 时按上限分段，读完本批后再使用下一页游标', async t => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ aweme_id: String(i + 1) }))
  const { send, calls } = await fixture(t, { reply: path => {
    if (path.includes('/following/')) return { followings: rows.map(i => ({ sec_uid: 'u' + i.aweme_id })), offset: 20, has_more: true }
    return { aweme_list: rows, max_cursor: id, has_more: 0 }
  } })
  for (const key of ['likes', 'posts', 'following']) {
    const first = await send(key + '?sec_user_id=MS4_test&count=5')
    assert.equal(first.items.length, 5)
    assert.equal(first.has_more, true)
    const second = await send(key + '?sec_user_id=MS4_test&count=3&cursor=' + first.cursor)
    assert.equal(calls.at(-1).url.searchParams.get('count'), '5')
    assert.deepEqual([...first.items, ...second.items].map(x => x.aweme_id || x.sec_uid),
      rows.map(i => (key === 'following' ? 'u' : '') + i.aweme_id))
    assert.equal(second.cursor, key === 'following' ? '20' : id)
    assert.equal(second.has_more, key === 'following')
  }
})

test('稍后再看原样传递站点游标，末页可全部为失效作品', async t => {
  const offset = '1748535138621435'
  const { send, calls } = await fixture(t, { reply: () => calls.length === 1
    ? { items: [{ aweme_id: id }], offset, has_more: true, invalid_item_ids: ['2'] }
    : { items: [], offset: 0, has_more: false, invalid_item_ids: ['3', '4'] } })
  const first = await send('watchlater')
  assert.equal(first.cursor, offset)
  assert.equal(first.invalid_count, 1)
  const end = await send('watchlater?cursor=' + first.cursor)
  assert.equal(calls[1].url.searchParams.get('offset'), offset)
  assert.equal(end.has_more, false)
  assert.equal(end.invalid_count, 2)
  assert.equal(end.cursor, '0')
})
