import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app, type CookiesSetDetails, type Session } from 'electron'
import { isGoogleLoginHost } from './external-auth-domains'
import { waitForBrowserExit } from './external-auth-process'
import { executableCandidates } from './browser-executable'
import { cookieFailure } from './external-auth-diagnostics'

import type { ExternalAuthBrowser, ExternalAuthResult } from '../../shared/models'
export type { ExternalAuthBrowser, ExternalAuthResult } from '../../shared/models'

interface DevToolsVersion {
  Browser?: string
  'User-Agent'?: string
  webSocketDebuggerUrl?: string
}

interface DevToolsTarget {
  id: string
  url: string
  webSocketDebuggerUrl: string
}

interface CdpCookie {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

interface CdpCookieParam {
  name: string
  value: string
  url?: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  expires?: number
  sameSite?: 'Strict' | 'Lax' | 'None'
}

const visibleBrowserProcesses = new Map<string, ChildProcess>()

// macOS 关闭最后一个窗口后，浏览器仍可能持有此配置。重启 SessionBox 后也要识别它。
function hasMacLoginBrowser(browser: ExternalAuthBrowser, profileDir: string): boolean {
  if (process.platform !== 'darwin') return false
  try {
    const pid = readlinkSync(join(profileDir, 'SingletonLock')).match(/-(\d+)$/)?.[1]
    if (!pid) return false
    const command = execFileSync('/bin/ps', ['-ww', '-p', pid, '-o', 'command='], {
      encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return executableCandidates(browser).some(exe => command.startsWith(exe + ' '))
      && (command + ' ').includes(' --user-data-dir=' + profileDir + ' ')
      && !command.includes(' --headless')
  } catch {
    return false
  }
}

function writeExternalAuthLog(event: string, context: Record<string, unknown>): void {
  try {
    appendFileSync(
      join(app.getPath('userData'), 'external-auth.log'),
      `${JSON.stringify({ timestamp: new Date().toISOString(), event, ...context })}\n`,
      'utf8'
    )
  } catch {
    // 登录同步不能因诊断日志写入失败而中断。
  }
}

function describeAuthUrl(value?: string | null): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}${url.search ? `?${[...url.searchParams.keys()].join(',')}` : ''}`
  } catch {
    return 'invalid-url'
  }
}

function summarizeCookieDomains(cookies: CdpCookie[]): Array<{ domain: string; count: number }> {
  const counts = new Map<string, number>()
  for (const cookie of cookies) {
    const domain = cookie.domain.replace(/^\./, '').toLowerCase()
    counts.set(domain, (counts.get(domain) || 0) + 1)
  }
  return [...counts.entries()].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count)
}

function isCompletionUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !isGoogleLoginHost(parsed.hostname)
  } catch {
    return false
  }
}

function getProfileDir(browser: ExternalAuthBrowser, containerId: string): string {
  const safeContainerId = (containerId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')
  return join(app.getPath('userData'), 'external-auth-profiles', browser, safeContainerId)
}

export function getExternalAuthProfileDirs(containerId: string): string[] {
  return (['chrome', 'edge'] as const).map((browser) => getProfileDir(browser, containerId))
}

function endpointFromProfile(profileDir: string): string | null {
  const activePortPath = join(profileDir, 'DevToolsActivePort')
  if (!existsSync(activePortPath)) return null
  try {
    const [port] = readFileSync(activePortPath, 'utf8').split(/\r?\n/)
    if (/^\d+$/.test(port)) return `http://127.0.0.1:${port}`
  } catch {
    // 文件可能正被浏览器更新。
  }
  return null
}

async function fetchJson<T>(url: string, options?: RequestInit, timeoutMs = 1200): Promise<T | null> {
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return null
    return await response.json() as T
  } catch {
    return null
  }
}

function matchesBrowser(version: DevToolsVersion, browser: ExternalAuthBrowser): boolean {
  const signature = `${version.Browser || ''} ${version['User-Agent'] || ''}`.toLowerCase()
  return browser === 'edge'
    ? signature.includes('edg/') || signature.includes('edge')
    : signature.includes('chrome/') && !signature.includes('edg/')
}

async function findEndpoint(browser: ExternalAuthBrowser, profileDir: string): Promise<string | null> {
  const endpoint = endpointFromProfile(profileDir)
  if (!endpoint) return null
  const version = await fetchJson<DevToolsVersion>(`${endpoint}/json/version`)
  if (version?.webSocketDebuggerUrl && matchesBrowser(version, browser)) return endpoint
  return null
}

async function launchDedicatedBrowser(
  browser: ExternalAuthBrowser,
  profileDir: string,
  url: string,
  enableCdp: boolean
): Promise<ChildProcess | null> {
  const executable = executableCandidates(browser).find((candidate) =>
    process.platform === 'linux' ? true : existsSync(candidate)
  )
  if (!executable) return null

  try {
    mkdirSync(profileDir, { recursive: true })
    const args = [
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--new-window'
    ]
    if (enableCdp) args.push('--headless=new', '--remote-debugging-port=0')
    args.push(url)
    const child = spawn(executable, args, { detached: true, stdio: 'ignore' })
    child.once('error', (error: NodeJS.ErrnoException) => {
      writeExternalAuthLog('browser-spawn-failed', { browser, enableCdp, code: error.code })
      if (visibleBrowserProcesses.get(profileDir) === child) visibleBrowserProcesses.delete(profileDir)
    })
    const spawned = await new Promise<boolean>(resolve => {
      child.once('spawn', () => resolve(true))
      child.once('error', () => resolve(false))
    })
    if (!spawned) return null
    writeExternalAuthLog('browser-spawned', { browser, enableCdp, pid: child.pid })
    if (!enableCdp && !visibleBrowserProcesses.has(profileDir)) {
      visibleBrowserProcesses.set(profileDir, child)
      child.once('exit', () => {
        if (visibleBrowserProcesses.get(profileDir) === child) {
          visibleBrowserProcesses.delete(profileDir)
        }
      })
    }
    child.unref()
    return child
  } catch {
    return null
  }
}

async function checkBrowserExit(profileDir: string, context: Record<string, unknown>): Promise<boolean> {
  const child = visibleBrowserProcesses.get(profileDir)
  const startedAt = Date.now()
  const ready = await waitForBrowserExit(child)
  writeExternalAuthLog(ready ? 'browser-ready' : 'browser-still-open', {
    ...context, tracked: !!child, waitedMs: Date.now() - startedAt
  })
  return ready
}

async function waitForEndpoint(
  browser: ExternalAuthBrowser,
  profileDir: string,
  timeoutMs = 10_000
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const endpoint = await findEndpoint(browser, profileDir)
    if (endpoint) return endpoint
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return null
}

async function openCdpEndpoint(browser: ExternalAuthBrowser, profileDir: string) {
  const existing = await findEndpoint(browser, profileDir)
  if (existing) {
    writeExternalAuthLog('cdp-endpoint-existing', { browser, profileDir, endpoint: existing })
    return { endpoint: existing, child: undefined }
  }

  const activePortPath = join(profileDir, 'DevToolsActivePort')
  try {
    if (existsSync(activePortPath)) unlinkSync(activePortPath)
  } catch { /* 启动时会再次覆盖 */ }

  const child = await launchDedicatedBrowser(browser, profileDir, 'about:blank', true)
  if (!child) {
    writeExternalAuthLog('cdp-launch-failed', { browser, profileDir })
    return null
  }
  const endpoint = await waitForEndpoint(browser, profileDir)
  writeExternalAuthLog(endpoint ? 'cdp-endpoint-ready' : 'cdp-endpoint-timeout', {
    browser,
    profileDir,
    endpoint: endpoint || undefined
  })
  return endpoint ? { endpoint, child } : null
}

class CdpClient {
  private socket: WebSocket | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  private listeners = new Set<(message: any) => void>()

  constructor(private readonly context: Record<string, unknown> = {}) {}

  async connect(url: string): Promise<void> {
    writeExternalAuthLog('cdp-connect-start', this.context)
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url)
      this.socket = socket
      const timer = setTimeout(() => {
        socket.close()
        writeExternalAuthLog('cdp-connect-timeout', this.context)
        reject(new Error('连接浏览器调试通道超时'))
      }, 5000)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        writeExternalAuthLog('cdp-connect-open', this.context)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        writeExternalAuthLog('cdp-connect-error', this.context)
        reject(new Error('无法连接浏览器调试通道'))
      }, { once: true })
      socket.addEventListener('message', (event) => this.handleMessage(event.data))
      socket.addEventListener('close', () => {
        writeExternalAuthLog('cdp-closed', this.context)
        this.rejectAll(new Error('浏览器调试通道已关闭'))
        for (const listener of this.listeners) listener({ method: 'Session.closed' })
      })
    })
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = 5000): Promise<T> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('浏览器调试通道未连接'))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const startedAt = Date.now()
      writeExternalAuthLog('cdp-command-start', { ...this.context, id, method, timeoutMs, parameterNames: Object.keys(params) })
      const timer = setTimeout(() => {
        this.pending.delete(id)
        writeExternalAuthLog('cdp-command-timeout', { ...this.context, id, method, elapsedMs: Date.now() - startedAt })
        reject(new Error(`浏览器调试命令超时: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          writeExternalAuthLog('cdp-command-success', { ...this.context, id, method, elapsedMs: Date.now() - startedAt })
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          writeExternalAuthLog('cdp-command-failed', { ...this.context, id, method, elapsedMs: Date.now() - startedAt })
          reject(error)
        }
      })
      this.socket!.send(JSON.stringify({ id, method, params }))
    })
  }

  onMessage(listener: (message: any) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.socket?.close()
    this.socket = null
  }

  private handleMessage(raw: string | ArrayBuffer | Blob): void {
    if (typeof raw !== 'string') return
    const message = JSON.parse(raw)
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message || 'CDP 调用失败'))
      else pending.resolve(message.result)
      return
    }
    for (const listener of this.listeners) listener(message)
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}

async function openAuthTarget(endpoint: string): Promise<DevToolsTarget | null> {
  const targets = await fetchJson<DevToolsTarget[]>(`${endpoint}/json/list`)
  const reusable = targets?.find((target) =>
    !!target.webSocketDebuggerUrl
    && (target.url === 'about:blank' || target.url.startsWith('chrome://newtab'))
  )
  if (reusable) return reusable
  return fetchJson<DevToolsTarget>(`${endpoint}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' }, 3000)
}

async function closeCdpBrowser(endpoint: string, context: Record<string, unknown> = {}): Promise<void> {
  const version = await fetchJson<DevToolsVersion>(`${endpoint}/json/version`)
  if (!version?.webSocketDebuggerUrl) return
  const client = new CdpClient(context)
  try {
    await client.connect(version.webSocketDebuggerUrl)
    await client.send('Browser.close')
  } catch {
    // Browser.close 会主动断开调试连接。
  } finally {
    client.close()
  }
}

function cookieMatchesHost(cookieDomain: string, hostname: string): boolean {
  const domain = cookieDomain.replace(/^\./, '').toLowerCase()
  const host = hostname.toLowerCase()
  return host === domain || (cookieDomain.startsWith('.') && host.endsWith(`.${domain}`))
}

function toElectronCookie(cookie: CdpCookie): CookiesSetDetails {
  const host = cookie.domain.replace(/^\./, '')
  const details: CookiesSetDetails = {
    url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || '/',
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite === 'Strict'
      ? 'strict'
      : cookie.sameSite === 'None'
        ? 'no_restriction'
        : cookie.sameSite === 'Lax'
          ? 'lax'
          : 'unspecified'
  }
  // Chromium 仅给域 Cookie 加前导点。主机 Cookie 由 URL 定位，指定 domain 会使 __Host- 被拒。
  if (cookie.domain.startsWith('.')) details.domain = cookie.domain
  if (cookie.expires > 0) details.expirationDate = cookie.expires
  return details
}

async function importCookies(
  targetSession: Session,
  cookies: CdpCookie[],
  hostnames: Set<string>,
  context: Record<string, unknown>
): Promise<number> {
  const selected = cookies.filter((cookie) =>
    !isGoogleLoginHost(cookie.domain.replace(/^\./, ''))
    && [...hostnames].some((hostname) => cookieMatchesHost(cookie.domain, hostname))
  )
  let imported = 0
  const failures: Record<string, number> = {}
  writeExternalAuthLog('cookies-selected', { ...context, selected: selected.length, hostnames: [...hostnames] })
  for (const cookie of selected) {
    try {
      await targetSession.cookies.set(toElectronCookie(cookie))
      imported++
    } catch (error) {
      const reason = cookieFailure(error)
      failures[reason] = (failures[reason] || 0) + 1
    }
  }
  if (imported > 0) await targetSession.cookies.flushStore()
  writeExternalAuthLog('cookies-imported', { ...context, imported, skipped: selected.length - imported, failures })
  return imported
}

function resolveSeedUrl(authUrl: string, originalSiteUrl?: string): string | null {
  const queue = [authUrl]
  const visited = new Set<string>()
  while (queue.length > 0 && visited.size < 8) {
    const value = queue.shift()!
    if (visited.has(value)) continue
    visited.add(value)
    try {
      const parsed = new URL(value)
      for (const key of ['redirect_uri', 'continue', 'redirect', 'next']) {
        const nested = parsed.searchParams.get(key)
        if (!nested) continue
        const nestedUrl = new URL(nested)
        if (isCompletionUrl(nestedUrl.href)) return nestedUrl.href
        queue.push(nestedUrl.href)
      }
    } catch { /* 忽略无法解析的嵌套参数 */ }
  }
  if (originalSiteUrl) {
    try {
      const parsed = new URL(originalSiteUrl)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
    } catch { /* 忽略无效页面地址 */ }
  }
  return null
}

function resolveTargetHostnames(authUrl: string, originalSiteUrl?: string): Set<string> {
  const hostnames = new Set<string>()
  const queue = [authUrl, originalSiteUrl].filter((value): value is string => !!value)
  const visited = new Set<string>()
  while (queue.length > 0 && visited.size < 12) {
    const value = queue.shift()!
    if (visited.has(value)) continue
    visited.add(value)
    try {
      const parsed = new URL(value)
      if (isCompletionUrl(parsed.href)) hostnames.add(parsed.hostname)
      for (const key of ['redirect_uri', 'continue', 'redirect', 'next']) {
        const nested = parsed.searchParams.get(key)
        if (nested) queue.push(nested)
      }
    } catch { /* 忽略无法解析的地址 */ }
  }
  return hostnames
}

async function seedTargetCookies(client: CdpClient, targetSession: Session, seedUrl: string | null): Promise<void> {
  if (!seedUrl) return
  const parsed = new URL(seedUrl)
  if (isGoogleLoginHost(parsed.hostname)) return
  const cookies = (await targetSession.cookies.get({})).filter((cookie) =>
    cookieMatchesHost(cookie.domain || parsed.hostname, parsed.hostname)
  )
  if (cookies.length === 0) return

  const params: CdpCookieParam[] = cookies.map((cookie) => {
    const item: CdpCookieParam = {
      name: cookie.name,
      value: cookie.value,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly
    }
    if (cookie.hostOnly) item.url = `${cookie.secure ? 'https' : 'http'}://${parsed.hostname}${cookie.path || '/'}`
    else item.domain = cookie.domain
    if (cookie.expirationDate) item.expires = cookie.expirationDate
    if (cookie.sameSite === 'strict') item.sameSite = 'Strict'
    else if (cookie.sameSite === 'lax') item.sameSite = 'Lax'
    else if (cookie.sameSite === 'no_restriction') item.sameSite = 'None'
    return item
  })
  await client.send('Network.setCookies', { cookies: params })
}

async function openLoginWindow(
  browser: ExternalAuthBrowser,
  profileDir: string,
  url: string,
  context: Record<string, unknown>
): Promise<ExternalAuthResult> {
  if (!await launchDedicatedBrowser(browser, profileDir, url, false)) {
    writeExternalAuthLog('failed', { ...context, error: 'visible-browser-launch-failed' })
    return { ok: false, error: `无法启动 ${browser === 'chrome' ? 'Chrome' : 'Edge'}，请检查浏览器是否已安装。` }
  }
  writeExternalAuthLog('pending', context)
  return { ok: true, pending: true }
}

export async function startExternalBrowserAuth(
  browser: ExternalAuthBrowser,
  authUrl: string,
  targetSession: Session,
  containerId: string,
  originalSiteUrl?: string,
  operationId?: string
): Promise<ExternalAuthResult> {
  const profileDir = getProfileDir(browser, containerId)
  const context = { operationId, phase: 'start', browser, profileDir }
  writeExternalAuthLog('start', { ...context, authUrl: describeAuthUrl(authUrl), originalSiteUrl: describeAuthUrl(originalSiteUrl) })
  if (hasMacLoginBrowser(browser, profileDir)) {
    writeExternalAuthLog('reuse-login-browser', context)
    return openLoginWindow(browser, profileDir, authUrl, context)
  }
  if (!await checkBrowserExit(profileDir, context)) {
    return { ok: false, error: '请先正常关闭该容器的外部登录窗口，等待浏览器退出后重试' }
  }
  const cdp = await openCdpEndpoint(browser, profileDir)
  if (!cdp) {
    writeExternalAuthLog('failed', { ...context, error: 'cdp-endpoint-unavailable' })
    return {
      ok: false,
      error: '无法准备外部登录 Profile，请关闭该容器已打开的外部浏览器后重试。'
    }
  }

  const { endpoint } = cdp
  const target = await openAuthTarget(endpoint)
  writeExternalAuthLog('auth-target', { ...context, endpoint, targetId: target?.id, targetUrl: describeAuthUrl(target?.url) })
  if (!target?.webSocketDebuggerUrl) return { ok: false, error: '无法准备外部登录页面' }

  const client = new CdpClient(context)
  try {
    await client.connect(target.webSocketDebuggerUrl)
    writeExternalAuthLog('cdp-connected', context)
    await Promise.all([client.send('Page.enable'), client.send('Network.enable')])
    const seedUrl = resolveSeedUrl(authUrl, originalSiteUrl)
    writeExternalAuthLog('seed-resolved', { ...context, seedUrl: describeAuthUrl(seedUrl) })
    await seedTargetCookies(client, targetSession, seedUrl)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    client.close()
    await closeCdpBrowser(endpoint, context)
  }

  if (!await waitForBrowserExit(cdp.child, 10_000)) {
    writeExternalAuthLog('profile-still-busy', context)
    return { ok: false, error: '登录配置仍在保存，请稍后重试。' }
  }
  return openLoginWindow(browser, profileDir, authUrl, context)
}

export async function completeExternalBrowserAuth(
  browser: ExternalAuthBrowser,
  authUrl: string,
  targetSession: Session,
  containerId: string,
  originalSiteUrl?: string,
  operationId?: string
): Promise<ExternalAuthResult> {
  const profileDir = getProfileDir(browser, containerId)
  const context = { operationId, phase: 'complete', browser, profileDir }
  writeExternalAuthLog('start', { ...context, authUrl: describeAuthUrl(authUrl), originalSiteUrl: describeAuthUrl(originalSiteUrl) })
  if (hasMacLoginBrowser(browser, profileDir)) {
    writeExternalAuthLog('browser-still-open', context)
    return { ok: false, error: '登录浏览器仍在运行，请在专用登录窗口按 ⌘Q 完全退出后再同步。' }
  }
  if (!await checkBrowserExit(profileDir, context)) {
    return { ok: false, error: '请先正常关闭该容器的外部登录窗口，等待浏览器退出后重试' }
  }
  const cdp = await openCdpEndpoint(browser, profileDir)
  if (!cdp) {
    writeExternalAuthLog('failed', { ...context, error: 'cdp-endpoint-unavailable' })
    return { ok: false, error: '无法读取登录结果，请先关闭外部登录浏览器后重试。' }
  }

  const { endpoint } = cdp
  const target = await openAuthTarget(endpoint)
  if (!target?.webSocketDebuggerUrl) {
    writeExternalAuthLog('failed', { ...context, error: 'auth-target-unavailable' })
    return { ok: false, error: '无法读取外部登录 Profile' }
  }

  const client = new CdpClient(context)
  try {
    await client.connect(target.webSocketDebuggerUrl)
    writeExternalAuthLog('cdp-connected', context)
    await client.send('Network.enable')
    const result = await client.send<{ cookies: CdpCookie[] }>('Network.getAllCookies')
    writeExternalAuthLog('cookies-read', { ...context, count: result.cookies?.length || 0, domains: summarizeCookieDomains(result.cookies || []) })
    const seedUrl = resolveSeedUrl(authUrl, originalSiteUrl)
    const hostnames = resolveTargetHostnames(authUrl, originalSiteUrl)
    writeExternalAuthLog('target-hostnames', { ...context, seedUrl: describeAuthUrl(seedUrl), hostnames: [...hostnames] })
    const cookieCount = await importCookies(targetSession, result.cookies || [], hostnames, context)
    if (cookieCount === 0) {
      return { ok: false, error: '没有找到目标网站的登录 Cookie，请确认登录已完成并关闭外部浏览器。' }
    }
    writeExternalAuthLog('complete', { ...context, cookieCount, finalUrl: describeAuthUrl(seedUrl) })
    return { ok: true, cookieCount, finalUrl: seedUrl || undefined }
  } catch (error) {
    writeExternalAuthLog('failed', { ...context, reason: 'sync-failed' })
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    client.close()
    await closeCdpBrowser(endpoint, context)
    writeExternalAuthLog('complete-cleanup', context)
  }
}
