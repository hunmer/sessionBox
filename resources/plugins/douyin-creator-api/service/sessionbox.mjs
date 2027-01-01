import { setTimeout as wait } from 'node:timers/promises'

const origin = 'https://creator.douyin.com'
const protocol = '2025-06-18'
const routes = {
  user: '/aweme/v1/creator/user/info/',
  home: '/aweme/janus/creator/data/overview/all/',
  works: '/janus/douyin/creator/data/overview/dashboard',
  fans: '/janus/douyin/creator/data/overview/dashboard/fans',
  benchmark: '/dp/douyin/v1/creator/item/author_diagnosis',
  profile: '/janus/douyin/creator/bff/data/fans/summary/v2',
  list: '/janus/douyin/creator/pc/work_list',
  item: '/web/api/creator/item/mget',
  summary: '/web/api/creator/data/item/summarize/',
  sources: '/janus/douyin/creator/data/item/play/source',
  search: '/janus/douyin/creator/data/item_analysis/search/keyword',
  retention: '/janus/douyin/creator/data/realtime/analysis/data_center',
  portrait: '/janus/douyin/creator/data/fans/item/portrait',
  preferences: '/janus/douyin/creator/data/fans/item/others',
  keywords: '/aweme/v1/creator/data/item/wordCloud/',
}

// 仅向 HTTP 调用方返回预设错误。MCP 错误和业务响应可能包含登录信息。
export class Failure extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

export function parseBody(body) {
  let data
  try {
    data = JSON.parse(body, (_, value, ctx) =>
      Number.isInteger(value) && !Number.isSafeInteger(value) ? ctx.source : value)
  } catch { throw new Failure('业务响应不是有效 JSON') }
  if (!data || Number(data.status_code ?? data.code ?? 0) !== 0) throw new Failure('业务请求失败，请检查登录和权限')
  return data
}

export async function readPages(read) {
  let body = '', total, encoded
  do {
    const part = await read(body.length)
    total ??= part.total
    encoded ??= part.base64Encoded
    if (part.offset !== body.length || total !== part.total || total > 4_194_304 || !part.body ||
        encoded !== part.base64Encoded) throw new Failure('响应分段不完整')
    body += part.body
  } while (body.length < total)
  if (body.length !== total) throw new Failure('响应长度不符')
  return parseBody(encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
}

function matches(key, method, q, { days = 7, cursor = '0', id }) {
  if (method !== (['works','benchmark'].includes(key) ? 'POST' : 'GET')) return false
  if (key === 'home') return q.get('last_days_type') === '1'
  if (key === 'fans') return q.get('recent_days') === String(days)
  if (key === 'list') return q.get('status') === '0' && q.get('scene') === 'star_atlas' &&
    q.get('count') === '12' && q.get('max_cursor') === cursor
  if (key === 'item') return q.get('ids')?.match(/\d+/g)?.includes(id)
  if (id && key !== 'user') {
    const target = q.get('item_id') ?? q.get('id') ?? q.get('aweme_id')
    if (target !== null || ['summary','sources','search'].includes(key)) return target === id
  }
  return true
}

export class Session {
  async request(method, params, notify = false) {
    const headers = { 'Content-Type':'application/json', Accept:'application/json, text/event-stream' }
    if (this.sid) {
      headers['Mcp-Session-Id'] = this.sid
      headers['MCP-Protocol-Version'] = protocol
    }
    const port = Number(process.env.SESSIONBOX_PORT || 9527)
    const response = await fetch('http://127.0.0.1:'+port+'/mcp', {
      method:method ? 'POST' : 'DELETE', headers, redirect:'error', signal:AbortSignal.timeout(30000),
      body:method && JSON.stringify({jsonrpc:'2.0',id:notify ? undefined : crypto.randomUUID(),method,params}),
    }).catch(() => { throw new Failure('无法连接 SessionBox，请检查 MCP 设置',503) })
    if (!response.ok) throw new Failure('MCP 会话不可用',503)
    if (!method || notify) return
    this.sid ??= response.headers.get('mcp-session-id')
    const {result, error} = await response.json()
    if (error || result?.isError) {
      const reason = error?.message || result.content?.[0]?.text || ''
      if (/Target moved/.test(reason)) throw new Failure('目标位置变化',412)
      if (/evicted|expired requestId|No resource|No data found/i.test(reason)) throw new Failure('响应缓存失效',504)
      throw new Failure('MCP 调用中止，请检查标签控制权和调试器状态')
    }
    return result
  }

  async call(tool, args) {
    const result = await this.request('tools/call', {name:'browser_'+tool, arguments:{space:this.space,...args}})
    const text = result.content[0]?.text
    return tool === 'page' || !text || /^ok$/i.test(text) ? text : JSON.parse(text)
  }

  async tabs() {
    await this.request('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'douyin-creator-api',version:'1.0'}})
    if (!this.sid) throw new Failure('缺少 MCP 会话')
    await this.request('notifications/initialized',{},true)
    return (await this.call('space',{op:'tabs'})).filter(t => t.origin === origin)
      .map(({tabId,title,active}) => ({tabId,title,active}))
  }

  async attach(tabId) {
    this.space = (await this.call('space',{op:'attach',tabId,idleMotion:false})).space
    const path = await this.script('return location.origin + location.pathname')
    if (!path.startsWith(origin+'/creator-micro/') ||
        !/^(home|data-center\/operation|content\/manage|work-management\/work-detail\/\d{14,22})$/.test(path.slice((origin+'/creator-micro/').length))) {
      throw new Failure('请先将目标标签切到创作者中心首页，避免离开编辑页',409)
    }
    this.initial = await this.script('return location.href')
    await this.net('start')
    this.started = true
  }

  async close() {
    try {
      if (!this.space) return
      const spaces = await this.request('tools/call',{name:'browser_space',arguments:{op:'list'}})
      if (!JSON.parse(spaces.content[0].text).some(s => s.space === this.space && s.control === 'agent')) return
      try {
        if (this.started) {
          await this.call('debugger',{op:'close'})
          if (this.current && this.current !== this.initial) await this.page({url:this.initial,view:'none'})
        }
      } finally { await this.call('space',{op:'finish'}) }
    } finally { if (this.sid) await this.request() }
  }

  net(op, args) { return this.call('network',{op,...args}) }
  page(args) { return this.call('page',{limit:12000,...args}) }
  go(path) {
    this.current = origin+'/creator-micro/'+path
    return this.page({url:this.current,view:'none'})
  }
  async script(code,params = {}) {
    const res = await this.call('script',{op:'execute',code,params})
    if (!res.success) throw new Failure('页面控件执行失败')
    return res.result
  }

  async capture(action, keys, options = {}) {
    await this.net('clear')
    await action()
    const pending = new Set(keys), seen = new Set(), batch = {}
    const end = Date.now() + (options.timeout ?? 12000)
    do {
      const list = offset => this.net('list',{filter:'creator.douyin.com',limit:100,offset})
      const {items,total} = await list(0)
      if (total > 100) items.push(...(await list(100)).items)
      for (const row of items) {
        const {requestId} = row
        if (seen.has(requestId) || !row.finished || !['XHR','Fetch'].includes(row.type)) continue
        seen.add(requestId)
        const url = new URL(row.url)
        if (url.origin !== origin) continue
        const key = [...pending].find(k => routes[k] === url.pathname)
        if (!key || !matches(key,row.method,url.searchParams,options)) continue
        if (row.error || row.status !== 200) throw new Failure('页面请求失败 '+key)
        if (key === 'works') {
          const {postData} = await this.net('detail',{requestId})
          if (Number(JSON.parse(postData).recent_days) !== (options.days ?? 7)) continue
        }
        try {
          batch[key] = await readPages(offset => this.net('body',{requestId,offset}))
        } catch (error) {
          if (error.status === 504) continue
          throw error
        }
        pending.delete(key)
      }
      if (!pending.size) return batch
      await wait(180)
    } while (Date.now() < end)
    const missing = [...pending].filter(k => !options.optional?.includes(k))
    if (missing.length) throw new Failure('未捕获响应 '+missing.join('、'),504)
    return batch
  }
}
