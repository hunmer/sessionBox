import { createCoreBridgeClient } from '../../_shared/sessionbox.mjs'
import { listSitePages } from '../../_shared/accounts.mjs'
import { createLogger, httpRoutes } from '../../_shared/server-kit.mjs'
import { fail, signed, videoDetail } from './video.mjs'
import { analytics } from './analytics.mjs'

const site = /^https:\/\/(?:www|space|member)\.bilibili\.com(?:\/|$)/i
const logger = createLogger({ prefix: 'BILIBILI_API', logFile: new URL('./service.log', import.meta.url) })

// 在已选标签页内发请求。Cookie 与 CSRF 令牌留在页面中。
async function pageFetch({ path, query, form }) {
  if (!['https://www.bilibili.com', 'https://space.bilibili.com', 'https://member.bilibili.com'].includes(location.origin)) {
    return { wrongPage: true }
  }
  let body
  if (form) {
    const csrf = document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1]
    if (!csrf) return { loginRequired: true }
    body = path === 'v3/fav/folder/del' ? new FormData() : new URLSearchParams()
    for (const [key, value] of Object.entries({ ...form, csrf })) body.append(key, value)
  }
  const host = path.startsWith('web/data/') ? 'member.bilibili.com' : 'api.bilibili.com'
  const url = 'https://' + host + '/x/' + path + (query ? '?' + new URLSearchParams(query) : '')
  const response = await fetch(url, {
    method: form ? 'POST' : 'GET', credentials: 'include', body,
    referrerPolicy: 'origin', redirect: 'error', signal: AbortSignal.timeout(15000)
  })
  return { status: response.status, text: await response.text() }
}

function client(bridge, pageId) {
  async function request(path, query, form) {
    const payload = JSON.stringify({ path, query, form })
    const result = await bridge.execute(pageId, '(' + pageFetch + ')(' + payload + ')')
    if (result?.wrongPage) fail(409, 'WRONG_PAGE', '所选标签页已离开 B 站')
    if (result?.loginRequired) fail(401, 'LOGIN_REQUIRED', '请重新登录 B 站')
    if (result?.status !== 200) fail(502, 'HTTP_ERROR', path + ' 请求失败，HTTP ' + result?.status)
    let response
    try {
      response = JSON.parse(result.text, (_, value, context) =>
        Number.isInteger(value) && !Number.isSafeInteger(value) ? context.source : value)
    } catch {
      fail(502, 'INVALID_RESPONSE', path + ' 响应异常，请检查页面验证提示')
    }
    const { code, data } = response || {}
    if (code === -101) {
      if (path === 'web-interface/nav' && data?.wbi_img) return data
      fail(401, 'LOGIN_REQUIRED', '请在所选页面登录 B 站')
    }
    if (code === -111) fail(401, 'INVALID_CSRF', '请刷新 B 站页面并重新登录')
    if (code !== 0) fail(502, 'BILIBILI_ERROR', path + ' 请求失败，code=' + code)
    if (data === null && ['web/data/article/thirty', 'web/data/article/rank'].includes(path)) return []
    if (!form && !data) fail(502, 'INVALID_RESPONSE', path + ' 未返回数据')
    return data
  }
  let nav
  request.nav = () => nav ??= request('web-interface/nav')
  return request
}

async function self(request) {
  const user = await request.nav()
  if (!user?.isLogin || !user.mid) fail(401, 'LOGIN_REQUIRED', '请在所选页面登录 B 站')
  return { mid: String(user.mid), nickname: user.uname, avatar_url: user.face, member: { level: user.level_info?.current_level } }
}

function id(value, name) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) {
    fail(400, 'INVALID_ID', name + ' 必须是正整数字符串')
  }
  return value
}

async function userId(request, params) {
  const mid = params.get('mid') || 'self'
  return mid === 'self' ? (await self(request)).mid : id(mid, 'mid')
}

async function folders(request, mid) {
  const data = await request('v3/fav/folder/created/list-all', { up_mid: mid })
  return (data.list || []).filter(f => f?.id).map(f => ({
    media_id: String(f.id), title: f.title, media_count: f.media_count, intro: f.intro, cover: f.cover
  }))
}

function pagination(params, max) {
  const pn = Number(params.get('pn') ?? 1)
  const ps = Number(params.get('ps') ?? max)
  if (!Number.isSafeInteger(pn) || pn < 1 || !Number.isInteger(ps) || ps < 1 || ps > max) {
    fail(400, 'INVALID_PAGINATION', 'pn 从 1 开始，ps 为 1 至 ' + max + ' 的整数')
  }
  return { pn, ps }
}

function resourceList(request, media_id, page) {
  return request('v3/fav/resource/list', {
    media_id, ...page, keyword: '', order: 'mtime', type: 0, tid: 0, platform: 'web'
  })
}

async function favorites(request, params) {
  const media_id = id(params.get('media_id'), 'media_id')
  const page = pagination(params, 36)
  const { info, medias, has_more } = await resourceList(request, media_id, page)
  const items = (medias || []).filter(m => m?.id || m?.bvid || m?.bv_id).map(m => ({
    resource: m.id && m.type ? m.id + ':' + m.type : null, bvid: m.bvid || m.bv_id,
    title: m.title, description: m.intro, cover_url: m.cover, duration: m.duration,
    author_id: String(m.upper?.mid || ''), author_name: m.upper?.name,
    statistics: m.cnt_info, collected_at: m.fav_time
  }))
  return { ...page, media_id, title: info?.title, items, total: info?.media_count || 0, has_more: Boolean(has_more) }
}

async function following(request, params) {
  const { pn, ps } = pagination(params, 24)
  const vmid = await userId(request, params)
  const data = await request('relation/followings', {
    vmid, pn, ps, order: 'desc', order_type: '', gaia_source: 'main_web', web_location: '333.1387'
  })
  const items = (data.list || []).filter(u => u?.mid).map(u => ({
    mid: String(u.mid), nickname: u.uname, avatar_url: u.face, signature: u.sign,
    follow_time: u.mtime, special: Boolean(u.special)
  }))
  return { pn, ps, items, total: data.total || 0, has_more: items.length > 0 && pn * ps < data.total }
}

async function posts(request, params) {
  const { pn, ps } = pagination(params, 30)
  const order = params.get('order') || 'pubdate'
  if (!['pubdate', 'click', 'stow'].includes(order)) fail(400, 'INVALID_ORDER', '投稿排序参数不正确')
  const mid = await userId(request, params)
  const data = await request('space/wbi/arc/search', signed(await request.nav(), {
    mid, pn, ps, tid: 0, keyword: '', order, platform: 'web', web_location: '1550101'
  }))
  const items = (data.list?.vlist || []).filter(v => v?.bvid).map(v => ({
    bvid: v.bvid, title: v.title, author_id: String(v.mid || mid), author_name: v.author,
    description: v.description, cover_url: v.pic?.replace(/^http:/, 'https:'), pub_date: v.created,
    duration: v.length?.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0),
    statistics: { play: v.play, comment: v.comment, danmaku: v.video_review }
  }))
  const total = data.page?.count || 0
  return { pn, ps, items, total, has_more: items.length > 0 && pn * ps < total }
}

async function cancel(request, _, { media_id, resources }) {
  id(media_id, 'media_id')
  if (!Array.isArray(resources) || !resources.length || resources.length > 20 ||
      !resources.every(r => typeof r === 'string' && /^[1-9]\d{0,19}:[1-9]\d{0,4}$/.test(r))) {
    fail(400, 'INVALID_RESOURCES', '请提供 1 至 20 个收藏列表中的 resource（ID:类型）')
  }
  const canceled = [...new Set(resources)]
  await request('v3/fav/resource/batch-del', null, { media_id, resources: canceled.join(','), platform: 'web' })
  return { media_id, canceled }
}

function folderFields({ title, privacy }) {
  if (typeof title !== 'string' || !title.trim()) fail(400, 'INVALID_TITLE', '请填写收藏夹标题')
  if (![0, 1, '0', '1'].includes(privacy)) fail(400, 'INVALID_PRIVACY', 'privacy 必须为 0（公开）或 1（私密）')
  return { title: title.trim(), privacy: Number(privacy) }
}

async function ownFolder(request, media_id) {
  id(media_id, 'media_id')
  const list = await folders(request, (await self(request)).mid)
  const folder = list.find(f => f.media_id === media_id)
  if (!folder) fail(404, 'FOLDER_NOT_FOUND', '当前账号下找不到该收藏夹')
  return folder
}

async function edit(request, _, body) {
  const { media_id, intro } = body
  const fields = folderFields(body)
  if (intro != null && typeof intro !== 'string') fail(400, 'INVALID_INTRO', '简介必须是字符串')
  id(media_id, 'media_id')
  const { mid } = await self(request)
  // list-all 没有封面和简介，编辑前从资源页读取，防止改名时清空原值。
  const { info } = await resourceList(request, media_id, { pn: 1, ps: 1 })
  if (String(info?.id) !== media_id || String(info.mid) !== mid) {
    fail(404, 'FOLDER_NOT_FOUND', '当前账号下找不到该收藏夹')
  }
  if (typeof info.cover !== 'string' || (intro == null && typeof info.intro !== 'string')) {
    fail(502, 'FOLDER_INCOMPLETE', '未取得原封面或简介，已停止编辑')
  }
  await request('v3/fav/folder/edit', null, {
    media_id, ...fields, intro: intro ?? info.intro, cover: info.cover
  })
  return { media_id, ...fields }
}

async function remove(request, _, { media_id, title }) {
  const current = await ownFolder(request, media_id)
  if (current.title === '默认收藏夹' || !title || current.title !== title) {
    fail(400, 'FOLDER_MISMATCH', '默认收藏夹不可删除，其他收藏夹需填写当前完整标题')
  }
  await request('v3/fav/folder/del', null, { media_ids: media_id, platform: 'web' })
  return { deleted: media_id }
}

export function createRoutes({ bridgeUrl, bridgeToken, log = logger,
  bridge = createCoreBridgeClient({ baseUrl: bridgeUrl, token: bridgeToken, withExecute: true, timeoutMs: 20000 })
} = {}) {
  const pages = () => listSitePages(bridge, site)
  const run = fn => async ({ req, url, body, json }) => {
    const selected = req.headers['x-session-page']
    if (req.method === 'POST' && !selected) fail(400, 'PAGE_REQUIRED', '写操作必须指定 x-session-page')
    const open = (await pages()).filter(p => p.open && site.test(p.currentUrl || p.url))
    if (!selected && open.length > 1) fail(409, 'PAGE_REQUIRED', '多个 B 站页面已打开，请指定 x-session-page')
    const page = selected ? open.find(p => p.id === selected) : open[0]
    if (!page) fail(400, 'NO_ACCOUNT', '请在所选页面打开 https://www.bilibili.com/ 并登录')
    const data = await fn(client(bridge, page.id), url.searchParams, body ?? {})
    json(200, { page_id: page.id, ...data })
  }
  const routes = {
    'GET /health': ({ json }) => json(200, { ok: true }),
    'GET /v1/sessionbox/pages': async ({ json }) => json(200, {
      pages: (await pages()).map(({ id, name, open }) => ({ id, name, open }))
    }),
    'GET /v1/sessionbox/account': run(self),
    'GET /v1/folders': run(async (request, params) => {
      const mid = await userId(request, params)
      return { mid, folders: await folders(request, mid) }
    }),
    'GET /v1/favorites': run(favorites),
    'GET /v1/following': run(following),
    'GET /v1/posts': run(posts),
    'GET /v1/detail': run(videoDetail),
    'POST /v1/favorites/cancel': run(cancel),
    'POST /v1/folders/add': run(async (request, _, body) => {
      const result = await request('v3/fav/folder/add', null, folderFields(body))
      if (!result?.id) fail(502, 'CREATE_UNCONFIRMED', '未返回收藏夹 ID，请刷新列表核对')
      return { media_id: String(result.id) }
    }),
    'POST /v1/folders/edit': run(edit),
    'POST /v1/folders/delete': run(remove)
  }
  for (const [path, route] of Object.entries(analytics)) {
    routes['GET /v1/analytics/' + path] = run((request, params) => route.read({
      get: (endpoint, query) => request('web/data/' + endpoint, query),
      params, page: () => pagination(params, 20), mid: async () => (await self(request)).mid
    }))
  }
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
