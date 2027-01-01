import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { collect } from './collector.mjs'
import { Failure } from './sessionbox.mjs'

const ttl = 15*60*1000
const invalid = () => { throw new Failure('参数无效，请检查接口说明',400) }
function allow(obj, names) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !names.includes(k))) invalid()
}
function target({account,tabId}) {
  if (account !== undefined && (typeof account !== 'string' || !/^[\w.-]{1,64}$/.test(account))) invalid()
  if (tabId !== undefined && (typeof tabId !== 'string' || !/^[\w-]{1,100}$/.test(tabId))) invalid()
  return {account,tabId}
}
async function options(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Failure('需要 application/json',415)
  let body = '', data
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > 8192) throw new Failure('请求体过大',413)
  }
  try { data = JSON.parse(body) } catch { invalid() }
  allow(data,['account','tabId','periods','posts','details','profile','benchmark','async','format'])
  const {periods=[7,30],posts='all',details={},profile=true,benchmark=true,async=true,format='review-v1'} = data
  allow(details,['latest','topGained'])
  const {latest=0,topGained=0} = details
  if (!Array.isArray(periods) || !periods.includes(7) || !periods.every(d => [7,30].includes(d)) ||
      new Set(periods).size !== periods.length || !['all',false].includes(posts) ||
      ![latest,topGained].every(n => Number.isInteger(n) && n >= 0 && n <= 20) ||
      (!posts && (latest || topGained)) || ![profile,benchmark,async].every(v => typeof v === 'boolean') ||
      format !== 'review-v1') invalid()
  return {...target(data),op:'collect',periods,posts,details:{latest,topGained},profile,benchmark,async}
}

function query(path, params) {
  const post = path.match(/^\/v1\/posts\/(\d{14,22})(?:\/(traffic|retention|audience|keywords))?$/)
  const op = post ? (post[2] || 'post') : path === '/v1/fans/profile' ? 'profile'
    : path.match(/^\/v1\/(accounts|account|overview|trends|benchmark|posts)$/)?.[1]
  if (!op) throw new Failure('接口不存在',404)
  const timed = ['overview','trends'].includes(op)
  const args = Object.fromEntries(params)
  allow(args,['tabId','account',...timed ? ['days'] : [],...op==='posts' ? ['all'] : []])
  const {days=op === 'trends' ? '30':'7', all='false'} = args
  if (!['7','30'].includes(days) || !['true','false'].includes(all)) invalid()
  return {...target(args),op,id:post?.[1],all:all==='true',days:+days,periods:timed ? [+days]:[],
    profile:op==='profile',benchmark:op==='benchmark'}
}

const safe = error => error instanceof Failure ? error : new Failure('数据结构异常或服务执行失败')
function createHandler({run=collect,token=process.env.DOUYIN_CREATOR_API_TOKEN} = {}) {
  const jobs = new Map()
  let busy = false
  async function execute(opts, job) {
    busy = true
    const start = Date.now()
    let stage = '初始化'
    try {
      const result = await run(opts, value => {
        stage = value
        if (job) job.progress = value
      })
      console.info(new Date().toISOString(),opts.op,'完成',stage,Date.now()-start+'ms')
      if (job) Object.assign(job,{status:'succeeded',result})
      return result
    } catch (error) {
      const reason = safe(error)
      console.warn(new Date().toISOString(),opts.op,stage,reason.status,reason.message)
      if (!job) throw reason
      Object.assign(job,{status:'failed',error:reason.message})
    } finally {
      busy = false
      if (job) setTimeout(() => jobs.delete(job.id),ttl).unref()
    }
  }
  return (async (req,res) => {
    const send = (status,data,type='application/json') => {
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"})
      res.end(type==='application/json' ? JSON.stringify(data) : data)
    }
    try {
      const {origin,host,authorization} = req.headers
      const local = ['127.0.0.1','localhost'].map(name => name+':'+req.socket.localPort)
      const trusted = [...local,...['127.0.0.1','localhost'].map(name => name+':'+Number(process.env.SESSIONBOX_GATEWAY_PORT || 19100))]
      if (!local.includes(host) || (origin && !trusted.some(h => origin === 'http://'+h)) ||
          ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) throw new Failure('不允许跨站请求',403)
      const {pathname:path,searchParams} = new URL(req.url,'http://127.0.0.1')
      const get = req.method === 'GET'
      if (get && ['/','/demo.html','/demo.js'].includes(path)) {
        const js = path === '/demo.js'
        return send(200,await readFile(new URL(js ? '../demo.js':'../demo.html',import.meta.url)),js?'text/javascript':'text/html')
      }
      if (get && path === '/health') return send(200,{ok:true,busy,auth:!!token})
      if (token && authorization !== 'Bearer '+token) throw new Failure('需要插件 Bearer Token',401)
      if (get && path.startsWith('/v1/jobs/')) {
        const job = jobs.get(path.slice('/v1/jobs/'.length))
        if (!job) throw new Failure('任务不存在或已过期',404)
        return send(200,job)
      }
      const opts = get ? query(path,searchParams) : req.method === 'POST' && path === '/v1/collect' ? await options(req) : null
      if (!opts) throw new Failure('接口不存在',404)
      if (busy) throw new Failure('已有采集进行中，请稍后再试',409)
      if (!opts.async) return send(200,await execute(opts))
      if (jobs.size >= 20) jobs.delete(jobs.keys().next().value)
      const job = {id:crypto.randomUUID(),status:'running',progress:'初始化'}
      jobs.set(job.id,job)
      send(202,job)
      void execute(opts,job)
    } catch (error) {
      const reason = safe(error)
      send(reason.status,{error:reason.message})
    }
  })
}

// 供原有独立集成测试使用。
export function createServer(options) {
  return http.createServer(createHandler(options))
}

export function createRoutes() {
  const handle = createHandler()
  return Object.fromEntries([
    'GET /health', 'GET /v1/accounts', 'GET /v1/account', 'GET /v1/overview', 'GET /v1/trends',
    'GET /v1/benchmark', 'GET /v1/fans/profile', 'GET /v1/posts', 'GET /v1/posts/:id',
    ...['traffic', 'retention', 'audience', 'keywords'].map(key => 'GET /v1/posts/:id/' + key),
    'GET /v1/jobs/:id', 'POST /v1/collect', 'GET /', 'GET /demo.html', 'GET /demo.js'
  ].map(key => [key, handle]))
}
