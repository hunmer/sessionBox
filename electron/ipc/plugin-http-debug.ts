import { app, BrowserWindow, clipboard, ipcMain, type WebContents } from 'electron'
import { join } from 'node:path'
import { pluginGateway } from '../services/plugin-gateway'
import { sitePages } from '../services/plugin-accounts'
import { guideUrls, httpGuidePrompt, saveHttpGuide } from '../services/plugin-http-guide'
import { createTaskQueue } from '../services/plugin-task-queue'
import type { HttpGuideAction, HttpOption, HttpOptionRequest, TaskScope, QueueAction } from '../../shared/plugin-http'
import { webviewManager } from '../services/webview-manager'
import { getSessionApiSettings, listPages } from '../services/store'

// 只在调试窗口内提供这两个插件原有的 SessionBox 页面操作，不注册到公共网关。
const pageSites = new Map([
  ['sessionbox.doubao-api', 'www.doubao.com'],
  ['sessionbox.qianwen-api', 'www.qianwen.com']
])

export function registerHttpDebug(currentPage?: (id: string) => Promise<string | undefined>) {
  const windows = new Map<WebContents, AbortController | undefined>()

  function open(pluginId = '') {
    const win = new BrowserWindow({
      width: 1120, height: 760, minWidth: 800, minHeight: 560,
      autoHideMenuBar: true,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false }
    })
    const sender = win.webContents
    windows.set(sender, undefined)
    const unsubscribe = pluginGateway.onChange(() => sender.send('on:plugin-http-changed'))
    win.on('closed', () => {
      unsubscribe()
      windows.get(sender)?.abort()
      windows.delete(sender)
    })
    const query = { view: 'http-debug', pluginId }
    if (process.env.ELECTRON_RENDERER_URL) {
      const url = new URL(process.env.ELECTRON_RENDERER_URL)
      url.search = new URLSearchParams(query).toString()
      return win.loadURL(url.href)
    }
    return win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }
  ipcMain.handle('plugin:http-open', (_event, pluginId?: string) => open(pluginId))

  const origin = () => 'http://127.0.0.1:' + getSessionApiSettings().port
  const baseUrl = (id: string) => origin() + pluginGateway.debugPath(id, '/').slice(0, -1)
  ipcMain.handle('plugin:http-guide', async (event, pluginId: string, action: HttpGuideAction) => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    const plugin = pluginGateway.list().find(p => p.pluginId === pluginId)
    if (!plugin?.routes.length) throw new Error('当前插件暂无可导出的接口')
    const base = baseUrl(pluginId)
    if (action === 'link') {
      const url = guideUrls(base).json
      clipboard.writeText(url)
      return url
    }
    if (action === 'prompt') {
      clipboard.writeText(httpGuidePrompt(plugin, base))
      return ''
    }
    if (action === 'download') return saveHttpGuide(plugin, base, app.getPath('downloads'))
    throw new Error('未知的接入操作')
  })
  // 任务由主进程持有，关窗只释放前台请求和事件订阅。
  let tasks: ReturnType<typeof createTaskQueue> | undefined
  ipcMain.handle('plugin:http-tasks', async (event, scope: TaskScope, action: QueueAction) => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    const { pluginId, page, route } = scope
    const plugin = pluginGateway.list().find(p => p.pluginId === pluginId)
    const form = plugin?.metadata[route]?.form
    if (!plugin || !form?.task?.concurrency || !route.startsWith('POST /') ||
        !plugin.routes.includes('GET ' + form.task.path)) throw new Error('未注册后台任务接口')
    tasks ??= createTaskQueue(async (target, path, body, signal) => {
      const headers = new Headers({ 'Content-Type': 'application/json' })
      if (target.page) headers.set('x-session-page', target.page)
      const res = await fetch(origin() + pluginGateway.debugPath(target.pluginId, path), {
        method: body === undefined ? 'GET' : 'POST', headers, body, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)])
      })
      return { status: res.status, text: await res.text(), headers: Object.fromEntries(res.headers) }
    }, target => {
      for (const sender of windows.keys()) {
        if (!sender.isDestroyed()) sender.send('on:plugin-http-tasks', target)
      }
    })
    let id: string | undefined
    if (action.type === 'add') {
      if (currentPage && ((await currentPage(pluginId)) ?? '') !== page) throw new Error('当前账号已变更，请重新确认')
      id = tasks.add(scope, form, action.body)
    } else if (action.type === 'stop') tasks.stop(scope, action.id)
    else if (action.type === 'forget') tasks.forget(scope, action.id)
    const result = action.type === 'result' ? tasks.result(scope, action.id) : undefined
    return { id, entries: tasks.list(scope), result }
  })
  const observers = new WeakSet<WebContents>()
  ipcMain.handle('plugin:http-list', ({ sender }) => {
    // 插件列表也需要感知异步注册的路由，但不授予调试窗口的代发权限。
    if (!windows.has(sender) && !observers.has(sender)) {
      observers.add(sender)
      const unsubscribe = pluginGateway.onChange(() => sender.send('on:plugin-http-changed'))
      sender.once('destroyed', unsubscribe)
    }
    return pluginGateway.list().map(({ pluginId, routes, metadata }) => ({
      pluginId, routes, metadata, pageSite: pageSites.get(pluginId), base: baseUrl(pluginId)
    }))
  })
  ipcMain.handle('plugin:http-options', async (event, request: HttpOptionRequest): Promise<HttpOption[]> => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    const { pluginId, route, name, page, authorization } = request
    const plugin = pluginGateway.list().find(item => item.pluginId === pluginId)
    const source = plugin?.metadata[route]?.params?.find(p => p.name === name)?.options
    if (!source) throw new Error('选项来源已失效，请刷新')
    if (source.source === 'pages') return sitePages(source.hosts, listPages(), webviewManager.listOpenPageViews()).map(({ value, label }) => ({ value, label }))
    if (!plugin?.routes.includes('GET ' + source.path)) throw new Error('未注册选项接口')
    const headers = new Headers()
    if (page) headers.set('x-session-page', page)
    if (authorization) headers.set('authorization', authorization)
    const response = await fetch(origin() + pluginGateway.debugPath(pluginId, source.path), {
      headers, redirect: 'error', signal: AbortSignal.timeout(30000)
    })
    if (!response.ok) throw new Error('读取选项失败 HTTP ' + response.status)
    const payload = await response.json() as Record<string, unknown> | unknown[]
    const rows = Array.isArray(payload) ? payload : payload?.[source.items || 'data']
    if (!Array.isArray(rows)) throw new Error('选项接口没有返回列表')
    const options = new Map<string, HttpOption>()
    for (const row of rows) {
      const kind = row?.meta?.type || row?.meta?.kind
      if (source.kind && kind && source.kind !== kind && !(source.kind === 'chat' && kind === 'text')) continue
      const id = typeof row === 'string' ? row : row?.[source.value || 'id']
      if (id == null || id === '') continue
      const value = String(id)
      const title = source.label ? row[source.label] : row.meta?.display_name || row.meta?.label || row.name || row.description
      options.set(value, { value, label: title && title !== value ? title + ' · ' + value : value })
    }
    return [...options.values()]
  })
  ipcMain.handle('plugin:http-image', async (event, pluginId: string, route: string, page: string, job: string, index: number) => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    const plugin = pluginGateway.list().find(p => p.pluginId === pluginId)
    const template = plugin?.metadata[route]?.imageRoute
    if (!template || !plugin?.routes.includes('GET ' + template) || !/^[\w-]+$/.test(job) ||
        !Number.isSafeInteger(index) || index < 0 || !page || page !== await currentPage?.(pluginId)) {
      throw new Error('图片路由或账号已失效')
    }
    const path = template.replace(':id', job).replace(':index', String(index))
    const res = await fetch(origin() + pluginGateway.debugPath(pluginId, path + '?preview=1'), {
      headers: { 'x-session-page': page }, redirect: 'error', signal: AbortSignal.timeout(30000)
    })
    const mime = res.headers.get('content-type') || ''
    if (!res.ok || !/^image\/(png|jpeg|webp|avif|gif)\b/i.test(mime) || !res.body) throw new Error('预览不可用')
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > 16 * 1024 * 1024) throw new Error('预览图片过大')
      chunks.push(chunk)
    }
    return { mime, bytes: Buffer.concat(chunks) }
  })
  ipcMain.handle('plugin:http-account', async (event, pluginId: string, page: string) => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    const path = '/v1/sessionbox/account'
    if (!page || !pluginGateway.list().some(p => p.pluginId === pluginId && p.routes.includes('GET ' + path))) return null
    const response = await fetch(origin() + pluginGateway.debugPath(pluginId, path), {
      headers: { 'x-session-page': page }, redirect: 'error', signal: AbortSignal.timeout(20000)
    })
    if (!response.ok) throw new Error('账号查询失败 HTTP ' + response.status)
    return response.json()
  })
  ipcMain.handle('plugin:http-cancel', event => {
    windows.get(event.sender)?.abort()
  })
  ipcMain.handle('plugin:http-send', async (event, { pluginId, method, path, headers, body, requestId, pageAction }) => {
    if (!windows.has(event.sender)) throw new Error('仅限 HTTP 调试窗口')
    let url: string
    const requestHeaders = new Headers(pageAction ? undefined : headers)
    if (pageAction) {
      const site = pageSites.get(pluginId)
      const page = await currentPage?.(pluginId)
      if (!site || !page || page !== pageAction.page || !['cookies', 'open', 'execute'].includes(pageAction.action)) {
        throw new Error('页面操作不可用，请确认当前账号')
      }
      const { action } = pageAction
      if (method !== (action === 'cookies' ? 'GET' : 'POST')) throw new Error('请求方法错误')
      if (action === 'open') {
        const target = new URL(JSON.parse(body).url)
        if (target.protocol !== 'https:' || target.hostname !== site) throw new Error('仅支持打开当前站点 HTTPS 页面')
      }
      url = origin() + '/api/v1/pages/' + encodeURIComponent(page) + '/' + action
      if (action === 'cookies') url += '?url=https://' + site
      const { token } = getSessionApiSettings()
      if (token) requestHeaders.set('Authorization', 'Bearer ' + token)
      requestHeaders.set('Content-Type', 'application/json')
    } else {
      url = origin() + pluginGateway.debugPath(pluginId, path)
    }
    for (const name of ['host', 'connection', 'content-length', 'transfer-encoding']) requestHeaders.delete(name)
    windows.get(event.sender)?.abort()
    const controller = new AbortController()
    windows.set(event.sender, controller)
    try {
      const response = await fetch(url, {
        method, headers: requestHeaders, redirect: 'manual', signal: controller.signal,
        body: ['GET', 'HEAD'].includes(method) ? undefined : body
      })
      const result = { status: response.status, headers: Object.fromEntries(response.headers) }
      const mime = response.headers.get('content-type') || ''
      const stream = /^text\/event-stream\b/i.test(mime)
      const binary = /^(image|video|audio)\//i.test(mime)
      const chunks: Uint8Array[] = []
      const decoder = new TextDecoder()
      let text = ''
      let size = 0
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.length
          if (binary) {
            if (size > 64 * 1024 * 1024) throw new Error('媒体超过 64 MB，请使用文件地址预览')
            chunks.push(chunk)
            continue
          }
          const part = decoder.decode(chunk, { stream: true })
          text += part
          if (stream && part && windows.get(event.sender) === controller) {
            event.sender.send('on:plugin-http-stream', requestId, part)
          }
          if (size > 16 * 1024 * 1024) {
            text += '\n… 响应超过 16 MB，显示已截断'
            break
          }
        }
      }
      if (binary) return { ...result, text: mime + ' · ' + size + ' B', bytes: Buffer.concat(chunks) }
      return { ...result, text: text + decoder.decode() }
    } finally {
      if (windows.get(event.sender) === controller) windows.set(event.sender, undefined)
    }
  })
  return open
}
