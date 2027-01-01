import type { RouteInfo } from '../../shared/plugin-http'
/** SessionBox 统一分发 /api/{插件 ID}/...，旧版插件仍可注册代理端口。 */
import type { IncomingMessage, ServerResponse } from 'node:http'

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
])

export type RouteHandler = (
  req: IncomingMessage, res: ServerResponse, params: Record<string, string>
) => unknown

export interface GatewayTarget {
  pluginId: string
  port?: number
  routes: string[]
  metadata: Record<string, RouteInfo>
}

export function createPluginGateway() {
  // key（全名+短名）→ target
  const targets = new Map<string, GatewayTarget>()

  const listeners = new Set<() => void>()
  let scheduled = false
  function changed() {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      for (const notify of listeners) notify()
    })
  }
  function onChange(notify: () => void) {
    listeners.add(notify)
    return () => listeners.delete(notify)
  }

  const shortId = (id: string) => id.replace(/^sessionbox\./, '')

  function register(pluginId: string, port: number) {
    if (!pluginId || !Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`非法的插件服务注册: ${pluginId} port=${port}`)
    }
    const existing = targets.get(shortId(pluginId))
    if (existing && (existing.pluginId !== pluginId || !existing.port)) throw new Error('插件 ID 冲突')
    const target: GatewayTarget = { pluginId, port, routes: [], metadata: {} }
    targets.set(pluginId, target)
    targets.set(shortId(pluginId), target)
    changed()
  }

  const handlers = new Map<string, Map<string, RouteHandler>>()

  function route(pluginId: string, method: string, path: string, handler: RouteHandler, info?: RouteInfo) {
    const id = shortId(pluginId)
    if (!/^[\w.-]+$/.test(id) || id === 'v1' || !/^[A-Z]+$/.test(method) ||
        !/^\/[^?#\s]*$/.test(path) || typeof handler !== 'function') throw new Error('无效的插件路由')
    const table = handlers.get(pluginId) ?? new Map<string, RouteHandler>()
    const target: GatewayTarget = targets.get(id) ?? { pluginId, metadata: {}, get routes() { return [...table.keys()] } }
    const key = method + ' ' + path
    if (target.pluginId !== pluginId || target.port || table.has(key)) {
      throw new Error('插件路由冲突 ' + key)
    }
    if (info) target.metadata[key] = structuredClone(info)
    table.set(key, handler)
    handlers.set(pluginId, table)
    changed()
    targets.set(id, target)
    targets.set(pluginId, target)
  }

  function unregister(pluginId: string) {
    if (targets.get(pluginId)?.pluginId !== pluginId) return
    handlers.delete(pluginId)
    changed()
    targets.delete(pluginId)
    targets.delete(shortId(pluginId))
  }

  function list(): GatewayTarget[] {
    const seen = new Set<string>()
    const out: GatewayTarget[] = []
    for (const target of targets.values()) {
      if (seen.has(target.pluginId)) continue // 全名/短名两个 key 指向同一 target
      seen.add(target.pluginId)
      out.push(target)
    }
    return out
  }

  /** 解析 /api/{pluginId}/{rest...}；/api/v1 保留给 bridge */
  function match(pathname: string): { target: GatewayTarget; rest: string } | null {
    if (!pathname.startsWith('/api/')) return null
    const seg = pathname.slice('/api/'.length)
    const slash = seg.indexOf('/')
    const key = slash === -1 ? seg : seg.slice(0, slash)
    if (!key || key === 'v1') return null
    const target = targets.get(key)
    if (!target) return null
    return { target, rest: slash === -1 ? '' : seg.slice(slash + 1) }
  }

  async function dispatch(target: GatewayTarget, req: IncomingMessage, res: ServerResponse, path: string, search: string) {
    const table = handlers.get(target.pluginId)!
    const parts = path.split('/')
    const method = req.method || 'GET'
    let handler = table.get(method + ' ' + path)
    const params: Record<string, string> = Object.create(null)
    if (!handler) {
      for (const [key, fn] of table) {
        const [verb, pattern] = key.split(' ')
        if (verb !== method || !pattern.includes(':')) continue
        const segments = pattern.split('/')
        if (segments.length !== parts.length || !segments.every((s, i) =>
          s.startsWith(':') ? !!parts[i] : s === parts[i])) continue
        segments.forEach((s, i) => {
          if (s.startsWith(':')) params[s.slice(1)] = decodeURIComponent(parts[i])
        })
        handler = fn
        break
      }
    }
    if (!handler) {
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS',
          'access-control-allow-headers': req.headers['access-control-request-headers'] || 'content-type, authorization'
        })
        return res.end()
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: '未知插件路由' }))
    }
    req.url = path + search
    await handler(req, res, params)
  }

  /** 反向代理一次请求；返回是否已处理（命中已注册插件） */
  async function proxy(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const hit = match(url.pathname)
    if (!hit) return false
    const { target, rest } = hit
    if (!target.port) {
      try {
        await dispatch(target, req, res, '/' + rest, url.search)
      } catch (error) {
        if (!res.headersSent) res.writeHead(error instanceof URIError ? 400 : 500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: '插件请求处理失败' }))
      }
      return true
    }
    const upstreamUrl = `http://127.0.0.1:${target.port}/${rest}${url.search}`

    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP.has(name.toLowerCase()) || value === undefined) continue
      headers[name] = Array.isArray(value) ? value.join(', ') : String(value)
    }

    try {
      const method = req.method || 'GET'
      const hasBody = method !== 'GET' && method !== 'HEAD'
      const upstream = await fetch(upstreamUrl, {
        method,
        headers,
        ...(hasBody ? { body: req as any, duplex: 'half' } : {}),
        redirect: 'manual',
      })

      const outHeaders: Record<string, string | string[]> = {}
      upstream.headers.forEach((value, name) => {
        const lower = name.toLowerCase()
        // fetch 已按解码后内容返回，剔除压缩/长度头避免客户端解析错乱
        if (lower === 'content-encoding' || lower === 'content-length' || lower === 'transfer-encoding') return
        outHeaders[name] = value
      })
      res.writeHead(upstream.status, outHeaders)
      if (upstream.body) {
        for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      }
      res.end()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      }
      res.end(JSON.stringify({
        error: `插件 ${target.pluginId} 服务不可达（port ${target.port}）: ${message}`,
        hint: '请确认该插件已启用且服务已启动',
      }))
    }
    return true
  }

  function debugPath(pluginId: string, path: string) {
    const target = targets.get(pluginId)
    if (!target || target.pluginId !== pluginId) throw new Error('插件服务已停用，请刷新')
    if (!/^\/(?!\/)/.test(path) || /[\\#\r\n]/.test(path)) throw new Error('请输入插件相对路径')
    const prefix = '/api/' + shortId(pluginId)
    const url = new URL(prefix + path, 'http://127.0.0.1')
    if (match(url.pathname)?.target !== target) throw new Error('路径超出插件范围')
    return url.pathname + url.search
  }

  return { onChange, route, register, unregister, list, match, proxy, debugPath }
}

/** 全局单例（bridge server 为单例，网关随之） */
export const pluginGateway = createPluginGateway()
