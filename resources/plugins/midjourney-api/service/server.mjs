import { readFileSync } from 'node:fs'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createCoreBridgeClient } from '../../_shared/sessionbox.mjs'
import { createAccountPicker, listSitePages } from '../../_shared/accounts.mjs'
import { createLogger, createPickAccount, createRequestHandler, parseJsonBody } from '../../_shared/server-kit.mjs'
import { pageRequest, imageUrls } from '../api-client.mjs'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function generation(body) {
  if (body.model && body.model !== 'midjourney') fail(400, 'model 应为 midjourney')
  let prompt = typeof body.prompt === 'string' && body.prompt.trim()
  if (!prompt) fail(400, '缺少 prompt')
  if (body.n !== undefined && (!Number.isInteger(body.n) || body.n < 1 || body.n > 4))
    fail(400, 'n 应为 1 到 4 的整数')
  if (body.response_format && body.response_format !== 'url') fail(400, '仅支持 url')
  if (body.size && body.size !== 'auto' && !/\s--(?:ar|aspect)\s/i.test(prompt)) {
    const match = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(body.size)
    if (!match) fail(400, 'size 应为宽x高')
    const [, w, h] = match.map(Number)
    const gcd = (a, b) => b ? gcd(b, a % b) : a
    const divisor = gcd(w, h)
    prompt += ` --ar ${w / divisor}:${h / divisor}`
  }
  return { prompt }
}

export function createServer({ bridge, log, interval = 3000 }) {
  const listPages = () => listSitePages(bridge, /^https:\/\/www\.midjourney\.com(?:\/|$)/i)
  const pick = createAccountPicker({ listPages: async () => (await listPages()).filter(p => p.open), siteName: 'Midjourney', siteUrlHint: 'https://www.midjourney.com/imagine',
    resolve: async id => id
  })
  const pickAccount = createPickAccount({ accounts: { pick }, listPages })

  async function handle(req, res, path, url, raw) {
    const json = data => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const get = req.method === 'GET'
    if (get && path === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' })
      return res.end(readFileSync(new URL('../demo.html', import.meta.url)))
    }
    if (get && path === '/health') return json({ status: 'ok', service: 'midjourney-api' })
    if (get && path === '/v1/models')
      return json({ object: 'list', data: [{ id: 'midjourney', object: 'model', owned_by: 'midjourney/image', created: 0 }] })
    if (get && path === '/v1/sessionbox/pages')
      return json({ pages: (await listPages()).map(({ id, name, open }) => ({ id, name, open })) })

    const history = get && path === '/v1/images/history'
    const lookup = get && path.match(/^\/v1\/images\/jobs\/([\w-]+)$/)
    const submit = req.method === 'POST' && path === '/v1/images/generations'
    if (!history && !lookup && !submit) fail(404, '未知接口')
    const body = parseJsonBody(req, raw)
    const input = submit && generation(body)
    const { page } = await pickAccount(req, body)
    async function call(action, args) {
      const result = await bridge.execute(page.id, `(${pageRequest})(${JSON.stringify(action)},${JSON.stringify(args)})`)
      if (result?.status === 401) fail(401, '请在 SessionBox 打开 Midjourney 页面并登录')
      if (!result || result.status) fail(result?.status || 502, 'Midjourney 请求失败 ' + action)
      return result
    }
    if (history) {
      const limit = Number(url.searchParams.get('limit') ?? 20)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'limit 应为 1 到 100')
      const { jobs } = await call('history', { limit })
      return json({ data: jobs.map(job => ({ id: job.id, prompt: job.full_command, images: imageUrls(job) })) })
    }
    const id = lookup ? lookup[1] : (await call('submit', input)).id
    if (!id) fail(502, 'Midjourney 未返回任务 ID，请查看网页提示')
    const deadline = Date.now() + 300000
    do {
      const { job } = await call('status', { id })
      if (!job && lookup) fail(404, '未找到任务')
      const status = job?.current_status || 'pending'
      const data = status === 'completed' ? imageUrls(job, body.n) : []
      if (lookup || status === 'completed')
        return json({ created: Math.floor(Date.now() / 1000), id, status, data })
      if (['error', 'cancelled', 'failed'].includes(status)) fail(502, `任务 ${id} ${status}`)
      await sleep(interval)
    } while (!res.destroyed && Date.now() < deadline)
    fail(504, '请查询任务 ' + id)
  }
  const handler = createRequestHandler({ handle, log,
    allowHeaders: 'Content-Type, Authorization, X-Session-Page' })
  return http.createServer((req, res) => {
    if (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:19207') {
      res.writeHead(403)
      return res.end()
    }
    handler(req, res)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const log = createLogger({ prefix: '[midjourney]', logFile: new URL('./service.log', import.meta.url) })
  const bridge = createCoreBridgeClient({ baseUrl: process.env.SESSIONBOX_API_URL,
    token: process.env.SESSIONBOX_API_TOKEN, withExecute: true, timeoutMs: 90000 })
  createServer({ bridge, log }).listen(19207, '127.0.0.1', () => log('listening 127.0.0.1:19207'))
}
