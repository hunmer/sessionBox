import { readFileSync } from 'node:fs'
import { submission, uploadInput } from './parameters.mjs'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCoreBridgeClient } from '../../_shared/sessionbox.mjs'
import { createAccountPicker, listSitePages } from '../../_shared/accounts.mjs'
import { createLogger, createPickAccount, createRequestHandler, parseJsonBody } from '../../_shared/server-kit.mjs'
import { pageRequest, imageUrls } from '../api-client.mjs'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function createHandler({ bridge, log, interval = 3000 }) {
  const listPages = () => listSitePages(bridge, /^https:\/\/www\.midjourney\.com(?:\/|$)/i)
  const pick = createAccountPicker({ listPages: async () => (await listPages()).filter(p => p.open), siteName: 'Midjourney', siteUrlHint: 'https://www.midjourney.com/imagine',
    resolve: async id => id
  })
  const pickAccount = createPickAccount({ accounts: { pick }, listPages })

  async function handle(req, res, path, url, raw) {
    const json = (data, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const get = req.method === 'GET'
    if (get && path === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' })
      return res.end(readFileSync(new URL('../demo.html', import.meta.url)))
    }
    if (get && path === '/editor.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      return res.end(readFileSync(new URL('../editor.js', import.meta.url)))
    }
    if (get && path === '/health') return json({ status: 'ok', service: 'midjourney-api' })
    if (get && path === '/v1/models')
      return json({ object: 'list', data: [{ id: 'midjourney', object: 'model', owned_by: 'midjourney/image', created: 0 }] })
    if (get && path === '/v1/sessionbox/pages')
      return json({ pages: (await listPages()).map(({ id, name, open }) => ({ id, name, open })) })

    const history = get && path === '/v1/images/history'
    const lookup = get && path.match(/^\/v1\/images\/jobs\/([\w-]+)$/)
    const file = get && path.match(/^\/v1\/images\/files\/([\w-]+)\/([0-3])$/)
    const editing = path === '/v1/images/edits'
    const submit = req.method === 'POST' && (editing || path === '/v1/images/generations')
    const upload = req.method === 'POST' && path === '/v1/images/uploads'
    if (!file && !history && !lookup && !submit && !upload) fail(404, '未知接口')
    const body = parseJsonBody(req, raw)
    if (file) body.page_id = url.searchParams.get('page_id')
    const input = upload ? uploadInput(body) : submit && submission(body, editing)
    const { page } = await pickAccount(req, body)
    async function call(action, args) {
      const result = await bridge.execute(page.id, `(${pageRequest})(${JSON.stringify(action)},${JSON.stringify(args)})`)
      if (result?.status === 401) fail(401, '请在 SessionBox 打开 Midjourney 页面并登录')
      if (!result || result.status) fail(result?.status || 502, 'Midjourney 请求失败 ' + action)
      return result
    }
    if (file) {
      const preview = url.searchParams.get('preview') === '1'
      const { image } = await call('file', { id: file[1], index: Number(file[2]), preview })
      res.writeHead(200, { 'content-type': preview ? 'image/webp' : 'image/png',
        'cache-control': 'private, no-store', 'cross-origin-resource-policy': 'same-origin' })
      return res.end(Buffer.from(image.split(',')[1], 'base64'))
    }
    if (upload) return json(await call('upload', input))
    if (history) {
      const limit = Number(url.searchParams.get('limit') ?? 20)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'limit 应为 1 到 100')
      const { jobs } = await call('history', { limit })
      return json({ data: jobs.map(job => ({ id: job.id, prompt: job.full_command, width: job.width, height: job.height, images: imageUrls(job) })) })
    }
    const result = lookup ? { id: lookup[1] } : await call('submit', input)
    const { id } = result
    if (!id) fail(502, 'Midjourney 提交失败，请查看网页提示 ' + (result.failure || ''))
    if (submit) {
      log(`submitted action=${input.payload.t} id=${id}`)
      if (body.async === true) return json({ id, status: 'submitted' }, 202)
    }
    const deadline = Date.now() + 300000
    do {
      const { job } = await call('status', { id })
      if (!job && lookup) fail(404, '未找到任务')
      const status = job?.current_status || 'pending'
      const data = status === 'completed' ? imageUrls(job, body.n) : []
      if (lookup || status === 'completed')
        return json({ created: Math.floor(Date.now() / 1000), id, status, data, prompt: job.full_command, width: job.width, height: job.height })
      if (['error', 'cancelled', 'failed'].includes(status)) fail(502, `任务 ${id} ${status}`)
      await sleep(interval)
    } while (!res.destroyed && Date.now() < deadline)
    fail(504, '请查询任务 ' + id)
  }
  const handler = createRequestHandler({ handle, log,
    allowHeaders: 'Content-Type, Authorization, X-Session-Page' })
  return ((req, res) => {
    if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${req.socket.localPort}`) {
      res.writeHead(403)
      return res.end()
    }
    handler(req, res)
  })
}

// 供原有独立集成测试使用。
export function createServer(options) {
  return http.createServer(createHandler(options))
}

export function createRoutes({ bridgeUrl, bridgeToken }) {
  const log = createLogger({ prefix: '[midjourney]', logFile: new URL('./service.log', import.meta.url) })
  const bridge = createCoreBridgeClient({ baseUrl: bridgeUrl, token: bridgeToken, withExecute: true, timeoutMs: 180000 })
  const handle = createHandler({ bridge, log })
  return Object.fromEntries([
    'GET /health', 'GET /v1/models', 'GET /v1/sessionbox/pages', 'GET /v1/images/history',
    'GET /v1/images/jobs/:id', 'GET /v1/images/files/:id/:index',
    'POST /v1/images/edits', 'POST /v1/images/generations', 'POST /v1/images/uploads',
    'GET /', 'GET /editor.js'
  ].map(key => [key, handle]))
}
