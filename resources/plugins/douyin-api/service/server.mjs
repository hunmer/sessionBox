import { createCoreBridgeClient } from '../../_shared/sessionbox.mjs'
import { listSitePages } from '../../_shared/accounts.mjs'
import { createLogger, httpRoutes } from '../../_shared/server-kit.mjs'
import { detail, listResult, profile } from './parsers.mjs'

const site = /^https:\/\/www\.douyin\.com(?:\/|$)/i
const logger = createLogger({ prefix: 'DOUYIN_API', logFile: new URL('./service.log', import.meta.url) })

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code })
}

// 由 SessionBox 在已登录的抖音标签页中执行。这里只接收插件构建的固定站内路径和参数。
async function pageFetch({ path, query, form }) {
  if (location.origin !== 'https://www.douyin.com') return { wrongPage: true }
  const params = new URLSearchParams({
    device_platform: 'webapp', aid: 6383, channel: 'channel_pc_web',
    publish_video_strategy_type: 2, pc_client_type: 1, update_version_code: 170400,
    version_code: 170400, version_name: '17.4.0', platform: 'PC',
    support_h265: 1, support_dash: 1, cookie_enabled: navigator.cookieEnabled,
    browser_language: navigator.language, browser_platform: navigator.platform,
    browser_name: 'Chrome', browser_version: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] || '',
    screen_width: screen.width, screen_height: screen.height, ...query
  })
  const response = await fetch('/aweme/v1/web/' + path + '/?' + params, {
    method: form ? 'POST' : 'GET', credentials: 'include', mode: 'same-origin',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(15000)
  })
  return { status: response.status, text: await response.text() }
}

function client(bridge, pageId) {
  return async (path, query, form) => {
    const payload = JSON.stringify({ path, query, form })
    const response = await bridge.execute(pageId, '(' + pageFetch + ')(' + payload + ')')
    if (response?.wrongPage) fail(409, 'WRONG_PAGE', '请将所选页面切换到抖音网页版')
    if (response?.status !== 200) fail(502, 'HTTP_ERROR', '抖音请求失败，HTTP ' + response?.status)
    let data
    try {
      // 保留超出 JS 安全整数范围的游标和作品 ID。
      data = JSON.parse(response.text, (_, value, context) =>
        Number.isInteger(value) && !Number.isSafeInteger(value) ? context.source : value)
    } catch {
      fail(502, 'INVALID_RESPONSE', '抖音响应为空或格式异常，请检查页面登录和验证提示')
    }
    if (data?.status_code === 8) fail(401, 'LOGIN_REQUIRED', '抖音登录已失效，请重新登录')
    if (data?.status_code !== 0) fail(502, 'DOUYIN_ERROR', '抖音请求失败，status_code=' + data?.status_code)
    return data
  }
}

async function self(request) {
  const { user } = await request('user/profile/self')
  if (!user?.sec_uid) fail(401, 'LOGIN_REQUIRED', '未获取到当前账号，请先登录抖音')
  return user
}

async function list(kind, request, params) {
  const token = params.get('cursor') || '0'
  const limit = Number(params.get('count') || (kind === 'posts' ? 18 : 20))
  if (!/^\d{1,20}(:[1-9]\d{0,4}:([1-9]|1\d|20))?$/.test(token) ||
      !Number.isInteger(limit) || limit < 1 || limit > 20) {
    fail(400, 'INVALID_PAGINATION', '请原样传入上一页 cursor，count 应为 1 至 20 的整数')
  }
  // 站点可能忽略 count。续读同一批时保留原始请求数量，防止调整每页数量后漏项。
  const [cursor, consumed, originalCount] = token.split(':')
  const count = Number(originalCount || limit)
  let data
  if (kind === 'favorites') {
    data = await request('aweme/listcollection', {}, { count, cursor })
  } else if (kind === 'history') {
    data = await request('history/read', { max_cursor: cursor, count })
  } else if (kind === 'watchlater') {
    if (consumed) fail(400, 'INVALID_OFFSET', '稍后再看需要站点返回的数字游标')
    data = await request('watchlater/list', { offset: cursor, list_type: 0, operate_type: 0 })
  } else {
    const user = params.get('sec_user_id')
    const sec_user_id = !user || user === 'self' ? (await self(request)).sec_uid : user
    if (!/^[\w-]{1,200}$/.test(sec_user_id)) fail(400, 'INVALID_USER', 'sec_user_id 格式不正确')
    const common = { sec_user_id, count, max_cursor: cursor, whale_cut_token: '', cut_version: 1 }
    if (kind === 'following') {
      data = await request('user/following/list', {
        user_id: '', sec_user_id, offset: cursor, min_time: 0, max_time: 0, count,
        source_type: 4, gps_access: 0, address_book_access: 0, is_top: 1
      })
    } else if (kind === 'likes') {
      data = await request('aweme/favorite', { ...common, min_cursor: 0 })
    } else {
      data = await request('aweme/post', {
        ...common, locate_query: false, show_live_replay_strategy: 1,
        need_time_list: 0, time_list_query: 0, from_user_page: 1
      })
    }
  }
  const result = listResult(kind, data, cursor)
  if (kind === 'watchlater') return result
  const start = Number(consumed || 0)
  const end = start + limit
  if (end < result.items.length) {
    result.cursor = [cursor, end, count].join(':')
    result.has_more = true
  }
  result.items = result.items.slice(start, end)
  return result
}

function workId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) {
    fail(400, 'INVALID_ID', '作品 ID 必须是正整数字符串')
  }
  return value
}

// commit/item/digg 的 is_digg 与写入后的状态不一致，单条操作用详情确认，不重发写请求。
async function verifyLike(request, aweme_id, expected) {
  const { aweme_detail } = await request('aweme/detail', { aweme_id })
  if (String(aweme_detail?.aweme_id) !== aweme_id || aweme_detail.user_digged !== expected) {
    fail(502, 'LIKE_UNCONFIRMED', '作品详情未确认' + (expected ? '点赞' : '取消点赞') + '，请刷新核对')
  }
}

async function cancel(request, values, favorites) {
  if (!Array.isArray(values) || !values.length || values.length > 20) {
    fail(400, 'INVALID_IDS', 'aweme_ids 需包含 1 至 20 个作品 ID')
  }
  const ids = [...new Set(values.map(workId))]
  if (favorites && ids.length === 1) {
    const data = await request('aweme/collect', {}, { action: 0, aweme_id: ids[0], aweme_type: 107 })
    if (data.collects_flag !== false) fail(502, 'CANCEL_FAILED', '抖音未确认取消收藏')
  } else {
    const path = favorites ? 'aweme/cancel/collect/multi' : 'cancel/item/digg/multi'
    const data = await request(path, {}, {
      aweme_ids: ids.join(','),
      [favorites ? 'aweme_type_map' : 'item_type_map']: JSON.stringify(Object.fromEntries(ids.map(id => [id, 0])))
    })
    if (data.fatal_ids?.length) fail(502, 'CANCEL_FAILED', '部分作品取消失败，请刷新列表核对后再操作')
    if (!favorites && ids.length === 1) await verifyLike(request, ids[0], 0)
  }
  return { canceled: ids }
}

export function createRoutes({ bridgeUrl, bridgeToken, log = logger,
  bridge = createCoreBridgeClient({ baseUrl: bridgeUrl, token: bridgeToken, withExecute: true, timeoutMs: 20000 })
} = {}) {
  const pages = () => listSitePages(bridge, site)
  const run = fn => async ({ req, url, body, json }) => {
    const id = req.headers['x-session-page']
    if (req.method === 'POST' && !id) fail(400, 'PAGE_REQUIRED', '写操作必须指定 x-session-page')
    const candidates = (await pages()).filter(p => p.open && site.test(p.currentUrl || p.url))
    if (!id && candidates.length > 1) fail(409, 'PAGE_REQUIRED', '多个抖音页面已打开，请指定 x-session-page')
    const page = id ? candidates.find(p => p.id === id) : candidates[0]
    if (!page) fail(400, 'NO_ACCOUNT', '请在所选页面打开 https://www.douyin.com/ 并登录')
    const data = await fn(client(bridge, page.id), url.searchParams, body ?? {})
    json(200, { page_id: page.id, ...data })
  }
  const routes = {
    'GET /health': ({ json }) => json(200, { ok: true }),
    'GET /v1/sessionbox/pages': async ({ json }) => json(200, {
      pages: (await pages()).map(({ id, name, open }) => ({ id, name, open }))
    }),
    'GET /v1/sessionbox/account': run(async request => profile(await self(request))),
    'GET /v1/detail': run(async (request, params) => {
      const aweme_id = workId(params.get('aweme_id'))
      const { aweme_detail } = await request('aweme/detail', { aweme_id })
      if (!aweme_detail?.aweme_id) fail(404, 'NOT_FOUND', '作品不存在、已删除或不可见')
      return detail(aweme_detail)
    }),
    'POST /v1/likes': run(async (request, _, body) => {
      const aweme_id = workId(body.aweme_id)
      await request('commit/item/digg', {}, { aweme_id, item_type: 0, type: 1 })
      await verifyLike(request, aweme_id, 1)
      return { liked: aweme_id }
    }),
    'POST /v1/likes/cancel': run((request, _, body) => cancel(request, body.aweme_ids, false)),
    'POST /v1/favorites/cancel': run((request, _, body) => cancel(request, body.aweme_ids, true))
  }
  for (const kind of ['favorites', 'likes', 'history', 'watchlater', 'following', 'posts']) {
    routes['GET /v1/' + kind] = run((request, params) => list(kind, request, params))
  }
  // 网关默认允许跨域。个人数据和写操作只接受本机工具及宿主发起的请求。
  const handlers = httpRoutes(routes, { log, allowHeaders: 'content-type, x-session-page', strict: false })
  return Object.fromEntries(Object.entries(handlers).map(([key, handler]) => [key, (req, res) => {
    if (req.headers.origin && req.headers.origin !== bridgeUrl) {
      res.writeHead(403)
      return res.end()
    }
    res.setHeader('cache-control', 'no-store')
    return handler(req, res)
  }]))
}
