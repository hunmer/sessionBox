import { app, type Session, type WebContents } from 'electron'
import { join } from 'node:path'

// 桌面 Chrome 的普通 UA 只保留主版本，完整版本由高熵 Client Hints 提供。
const CHROME_VERSION = process.versions.chrome
const CHROME_MAJOR = CHROME_VERSION?.split('.')[0]

const PLATFORM_UA =
  process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : 'X11; Linux x86_64'

// 标准 Chrome UA（不含 Electron/应用名标识）
const CHROME_UA = `Mozilla/5.0 (${PLATFORM_UA}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`

// 移动端 Chrome UA
const MOBILE_CHROME_UA = `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Mobile Safari/537.36`

/**
 * 设置全局 UA 回退值，在 app ready 之前调用
 */
export function setupUserAgent(): void {
  app.userAgentFallback = CHROME_UA
}

/**
 * 获取指定账号的 User-Agent
 * 优先级：账号自定义 UA > 全局默认 Chrome UA
 */
export function getUserAgent(accountUserAgent?: string): string {
  return accountUserAgent || CHROME_UA
}

/** 移动端 UA（托盘小窗手机模式） */
export function getMobileUserAgent(): string {
  return MOBILE_CHROME_UA
}

const desktopPlatform =
  process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'

function chromeBrands(version: string) {
  return [
    { brand: 'Chromium', version },
    { brand: 'Google Chrome', version },
    { brand: 'Not_A Brand', version: version.includes('.') ? '8.0.0.0' : '8' }
  ]
}

// 区分仅维持 UA 的连接与用户主动调试，避免所有后台标签都无法休眠。
export const uaDebuggers = new WeakSet<Electron.Debugger>()

export function applyUserAgent(wc: WebContents, userAgent = CHROME_UA): void {
  wc.setUserAgent(userAgent)
  const debuggerApi = wc.debugger
  const mobile = userAgent === MOBILE_CHROME_UA
  if (userAgent !== CHROME_UA && !mobile) {
    // 恢复自定义 UA 时清除本模块设置的 CDP 覆盖，不断开外部调试器。
    if (uaDebuggers.has(debuggerApi) && debuggerApi.isAttached()) debuggerApi.detach()
    return
  }
  if (debuggerApi.isAttached() && !uaDebuggers.has(debuggerApi)) return
  try {
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('1.3')
      uaDebuggers.add(debuggerApi)
      debuggerApi.once('detach', () => uaDebuggers.delete(debuggerApi))
    }
    // 先排入命令再导航。新建视图在首次导航前可能没有渲染进程，不能在此等待。
    void debuggerApi.sendCommand('Emulation.setUserAgentOverride', {
      userAgent,
      userAgentMetadata: {
        brands: chromeBrands(CHROME_MAJOR),
        fullVersionList: chromeBrands(CHROME_VERSION),
        fullVersion: CHROME_VERSION,
        platform: mobile ? 'Android' : desktopPlatform,
        platformVersion: mobile ? '13.0.0' : process.getSystemVersion(),
        architecture: mobile || process.arch.startsWith('arm') ? 'arm' : 'x86',
        model: mobile ? 'Pixel 7' : '',
        mobile
      }
    }).catch(error => {
      if (uaDebuggers.delete(debuggerApi) && debuggerApi.isAttached()) debuggerApi.detach()
      if (!wc.isDestroyed()) console.warn('[UserAgent] 设置浏览器品牌失败', error.message)
    })
  } catch (error) {
    console.warn('[UserAgent] 无法设置浏览器品牌', error)
  }
}

// ===== Client Hints 改写 =====
// 默认桌面请求补齐三个低熵提示。高熵字段只在内核已经发送时更新。
interface HintIdentity {
  brands: string
  fullVersionList: string
  fullVersion: string
  mobile: string
  platform: string
  platformVersion?: string
  model?: string
}

function buildHintIdentity(userAgent: string): HintIdentity | null {
  const match = userAgent.match(/Chrome\/([\d.]+)/)
  if (!match) return null

  const parts = match[1].split('.')
  while (parts.length < 4) parts.push('0')
  const fullVersion = userAgent === CHROME_UA ? CHROME_VERSION : parts.join('.')
  const major = parts[0]

  let platform = '"Windows"'
  let platformVersion: string | undefined
  let model: string | undefined
  if (/Android/.test(userAgent)) {
    platform = '"Android"'
    platformVersion = '"13.0.0"'
    model = JSON.stringify(userAgent.match(/Android [^;]+; ([^)]+)/)?.[1] ?? 'Pixel 7')
  } else if (/Macintosh|Mac OS X/.test(userAgent)) {
    platform = '"macOS"'
  } else if (/X11|Linux/.test(userAgent)) {
    platform = '"Linux"'
  }

  const format = (version: string) =>
    chromeBrands(version).map(b => `"${b.brand}";v="${b.version}"`).join(', ')
  return {
    brands: format(major),
    fullVersionList: format(fullVersion),
    fullVersion: `"${fullVersion}"`,
    mobile: /iPhone|Mobile/.test(userAgent) ? '?1' : '?0',
    platform,
    platformVersion,
    model
  }
}

const desktopIdentity = buildHintIdentity(CHROME_UA)

function rewriteClientHints(
  headers: Record<string, string>,
  identity: HintIdentity
): Record<string, string> {
  const rewritten = { ...headers }
  if (identity === desktopIdentity) {
    const names = new Set(Object.keys(headers).map(name => name.toLowerCase()))
    if (!names.has('sec-ch-ua')) rewritten['Sec-CH-UA'] = identity.brands
    if (!names.has('sec-ch-ua-platform')) rewritten['Sec-CH-UA-Platform'] = identity.platform
    if (!names.has('sec-ch-ua-mobile')) rewritten['Sec-CH-UA-Mobile'] = identity.mobile
  }
  for (const name of Object.keys(rewritten)) {
    switch (name.toLowerCase()) {
      case 'sec-ch-ua':
        rewritten[name] = identity.brands
        break
      case 'sec-ch-ua-mobile':
        rewritten[name] = identity.mobile
        break
      case 'sec-ch-ua-platform':
        rewritten[name] = identity.platform
        break
      case 'sec-ch-ua-platform-version':
        if (identity.platformVersion) rewritten[name] = identity.platformVersion
        break
      case 'sec-ch-ua-model':
        if (identity.model) rewritten[name] = identity.model
        break
      case 'sec-ch-ua-full-version-list':
        rewritten[name] = identity.fullVersionList
        break
      case 'sec-ch-ua-full-version':
        rewritten[name] = identity.fullVersion
        break
    }
  }
  return rewritten
}

const hintsInstalled = new WeakSet<Session>()

/**
 * 在 session 上安装 Client Hints 改写，同一 session 重复调用无副作用。
 * 注意：Electron 每个 session 只允许一个 onBeforeSendHeaders 监听，
 * 后注册的会整体覆盖，勿在其他模块对同一 session 再注册
 */
export function installClientHintsRewrite(ses: Session, preload = join(__dirname, '../preload/user-agent.js')): void {
  if (hintsInstalled.has(ses)) return
  for (const type of ['frame', 'service-worker'] as const) {
    ses.registerPreloadScript({ type, filePath: preload })
  }
  hintsInstalled.add(ses)

  const urls = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*']
  ses.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    const headers = details.requestHeaders
    const ua = headers['User-Agent'] ?? headers['user-agent']
    const identity = ua === CHROME_UA ? desktopIdentity : ua && buildHintIdentity(ua)
    callback({
      requestHeaders: identity ? rewriteClientHints(headers, identity) : headers
    })
  })
}
