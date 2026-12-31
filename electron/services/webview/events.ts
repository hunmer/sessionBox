import { BrowserWindow, clipboard, dialog, Menu } from 'electron'
import type { Session } from 'electron'
import type { ViewEntry } from './types'
import type { BaseTabView } from './tab-view'
import { getSnifferDomains, getMutedSites } from '../store'
import { handleBeforeInputEvent } from '../shortcut-manager'
import { cacheFaviconFromUrl } from '../favicon-cache'
import { pluginEventBus, broadcastToRenderer } from '../plugin-event-bus'
import { addDownload, checkConnection, getAria2Config, isAria2Fetchable } from '../aria2'
import { isExternalDownloaderReady, launchExternalDownload } from '../external-downloader'
import { trackDownload } from '../system-downloads'
import { resolveDownloadPath } from '../download-path'
import { join } from 'path'

// 弹窗被拒后 Midjourney 会在原标签继续 Google 登录，再转发弹窗会启动第二次授权。
function usesMidjourneyLoginRedirect(source: string, target: URL): boolean {
  return source.startsWith('https://www.midjourney.com/')
    && target.origin === 'https://www.midjourney.com'
    && target.pathname === '/__/auth/handler'
    && target.searchParams.get('authType') === 'signInViaPopup'
    && target.searchParams.get('providerId') === 'google.com'
}

export function setupEventForwarding(
  tabId: string,
  view: BaseTabView,
  mainWindow: BrowserWindow,
  views: Map<string, ViewEntry>,
  snifferEnabled: Map<string, boolean>,
  onStartSniffing: (tabId: string) => void,
  aria2Enabled: () => boolean
): void {
  const wc = view.webContents
  const win = mainWindow

  const isWebUrl = (url: string) => url.startsWith('http://') || url.startsWith('https://') || url.startsWith('file:///')
  const canSend = () => !win.isDestroyed() && views.get(tabId)?.view === view
  const isGoogleAuthUrl = (url: string) => {
    try {
      const hostname = new URL(url).hostname.toLowerCase()
      return hostname === 'accounts.google.com' || hostname === 'accounts.google.cn'
    } catch {
      return false
    }
  }

  // 自动嗅探
  const autoSniff = (url: string) => {
    if (snifferEnabled.get(tabId)) return
    try {
      const hostname = new URL(url).hostname
      const domains: string[] = getSnifferDomains()
      if (domains.some(d => hostname === d || hostname.endsWith(`.${d}`))) {
        snifferEnabled.set(tabId, true)
        onStartSniffing(tabId)
      }
    } catch {
      // URL 解析失败，忽略
    }
  }

  wc.setWindowOpenHandler(({ url, disposition, frameName }) => {
    const entry = views.get(tabId)
    const target = URL.parse(url)
    const useRedirect = target && usesMidjourneyLoginRedirect(wc.getURL(), target)
    const accepted = isWebUrl(url) && !!entry && canSend() && !useRedirect && allowLoginNavigation(url, true)
    console.log('[WebviewManager] window open requested', {
      tabId,
      pageId: entry?.pageId ?? null,
      origin: target?.origin,
      useRedirect,
      disposition,
      frameName,
      accepted
    })
    if (accepted) {
      win.webContents.send('on:tab:open-url', entry.pageId, url, entry.lastNonAuthUrl || wc.getURL())
    }
    return { action: 'deny' }
  })

  // Keep guest-page script failures in the persistent procm log. Electron's
  // executeJavaScript APIs otherwise collapse the original exception into a
  // generic "Script failed to execute" rejection.
  wc.on('console-message', (details: any) => {
    if (details.level !== 'error') return
    // Chromium reports rejected extension messages as console errors when a
    // page has no matching receiver. Third-party pages can emit this forever;
    // it is expected noise and does not indicate a host/webview failure.
    if (details.message === 'Unchecked runtime.lastError: Could not establish connection. Receiving end does not exist.') {
      return
    }
    // console.error('[WebviewManager] guest console', {
    //   tabId,
    //   webContentsId: wc.id,
    //   url: wc.getURL(),
    //   level: details.level,
    //   message: details.message,
    //   line: details.lineNumber,
    //   sourceId: details.sourceId
    // })
  })

  // 保留 SessionBox 原始导航（包括 POST），不在异步弹窗结束后重放授权 URL。
  let continueInTab = false
  function allowLoginNavigation(url: string, popup = false): boolean {
    if (!canSend() || !wc.getURL().startsWith('https://www.midjourney.com/')) return true
    const target = URL.parse(url)
    if (!target || target.protocol !== 'https:') return true
    const handler = target.origin === 'https://www.midjourney.com'
      && target.pathname === '/__/auth/handler'
      && target.searchParams.get('providerId') === 'google.com'
      && target.searchParams.get('authType') === 'signInViaRedirect'
    const google = isGoogleAuthUrl(url)
    if (!handler && !google) return true
    if (!popup && google && continueInTab) return true
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      title: 'Midjourney 登录',
      message: '使用 Chrome 登录 Midjourney？',
      detail: 'Chrome 将从 Midjourney 网站开始登录。完成后关闭登录窗口，回到此标签同步。',
      buttons: ['使用 Chrome', '继续在 SessionBox 登录', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    })
    if (!popup) continueInTab = choice === 1
    if (choice === 0 && canSend()) win.webContents.send('on:tab:chrome-login', tabId)
    return choice === 1
  }
  function beforeNavigation(event: { isMainFrame: boolean; preventDefault(): void }, url: string) {
    if (!isWebUrl(url) || (event.isMainFrame && !allowLoginNavigation(url))) event.preventDefault()
  }
  wc.on('will-navigate', beforeNavigation)
  wc.on('will-redirect', beforeNavigation)

  wc.on('page-title-updated', (_event, title) => {
    if (canSend()) win.webContents.send('on:tab:title-updated', tabId, title)
  })

  const onNavState = () => {
    const entry = views.get(tabId)
    if (!entry || !canSend()) return
    win.webContents.send('on:tab:nav-state', tabId, {
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      isLoading: wc.isLoading()
    })
  }

  const checkAutoMute = (url: string) => {
    try {
      const hostname = new URL(url).hostname
      const mutedSites = getMutedSites()
      if (mutedSites.some((site) => hostname === site || hostname.endsWith(`.${site}`))) {
        const entry = views.get(tabId)
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.view.webContents.setAudioMuted(true)
        }
        if (canSend()) {
          win.webContents.send('on:tab:auto-muted', tabId)
        }
      }
    } catch {
      // URL 解析失败，忽略
    }
  }

  wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (!isMainFrame) return
    console.info('[WebviewManager] navigation committed to renderer', {
      tabId,
      webContentsId: wc.id,
      sessionStoragePath: wc.session.getStoragePath(),
      url,
      isInPlace
    })
  })

  wc.on('did-navigate', (_event, url) => {
    if (URL.parse(url)?.pathname !== '/__/auth/handler') continueInTab = false
    const entry = views.get(tabId)
    if (entry && !isGoogleAuthUrl(url)) entry.lastNonAuthUrl = url
    pluginEventBus.emit('tab:navigated', { tabId, url })
    if (canSend()) win.webContents.send('on:tab:url-updated', tabId, url)
    onNavState()
    checkAutoMute(url)
    autoSniff(url)
  })

  wc.on('did-navigate-in-page', (_event, url) => {
    const entry = views.get(tabId)
    if (entry && !isGoogleAuthUrl(url)) entry.lastNonAuthUrl = url
    if (canSend()) win.webContents.send('on:tab:url-updated', tabId, url)
    onNavState()
    checkAutoMute(url)
    autoSniff(url)
  })

  wc.on('did-start-loading', () => onNavState())
  wc.on('did-stop-loading', () => onNavState())
  wc.on('did-finish-load', () => {
    console.info('[WebviewManager] navigation finished', {
      tabId,
      webContentsId: wc.id,
      sessionStoragePath: wc.session.getStoragePath(),
      url: wc.getURL()
    })
  })
  wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return
    console.error('[WebviewManager] navigation failed', {
      tabId,
      webContentsId: wc.id,
      sessionStoragePath: wc.session.getStoragePath(),
      errorCode,
      errorDescription,
      validatedURL
    })
  })
  wc.on('render-process-gone', (_event, details) => {
    console.error('[WebviewManager] render process gone', {
      tabId,
      webContentsId: wc.id,
      sessionStoragePath: wc.session.getStoragePath(),
      reason: details.reason,
      exitCode: details.exitCode
    })
  })

  wc.on('page-favicon-updated', async (_event, favicons) => {
    if (favicons.length > 0 && canSend()) {
      const faviconUrl = favicons[0]
      const pageUrl = wc.getURL()
      let domain = ''
      try { domain = new URL(pageUrl).hostname } catch { /* 忽略无效 URL */ }

      if (domain) {
        const saved = await cacheFaviconFromUrl(faviconUrl, domain)
        if (!canSend()) return
        if (saved) {
          win.webContents.send('on:tab:favicon-updated', tabId, `site-icon://${domain}`)
          return
        }
      }
      win.webContents.send('on:tab:favicon-updated', tabId, faviconUrl)
    }
  })

  const notifyTabFocused = () => {
    const entry = views.get(tabId)
    if (!entry || !canSend()) return
    entry.lastActiveAt = Date.now()
    win.webContents.send('on:tab:focused', tabId)
  }

  wc.on('focus', notifyTabFocused)

  wc.on('input-event', (_event, input) => {
    if (input.type !== 'mouseDown') return
    notifyTabFocused()
  })

  // 右键菜单
  wc.on('context-menu', (_event, params) => {
    const menuItems = buildContextMenuItems(tabId, params, views, mainWindow)
    if (menuItems.length === 0) return
    const menu = Menu.buildFromTemplate(menuItems)
    menu.popup({ window: win })
  })

  // 下载拦截：同一 session 只注册一个处理器（多标签共享 session 时避免重复接管）
  ensureSessionDownloadHandler(wc.session, views, aria2Enabled)
}

/** 已注册下载拦截的 session，配合 WeakSet 去重 */
const downloadHandledSessions = new WeakSet<Session>()

/**
 * session 级 will-download 拦截。
 * 无容器标签共享默认 session、同容器标签共享 persist 分区，
 * 若按标签注册会一次下载触发 N 个处理器，产生 N 条重复记录。
 * will-download 回调的第三个参数即发起下载的 webContents，据此定位 referer 与标签。
 */
function ensureSessionDownloadHandler(
  session: Session,
  views: Map<string, ViewEntry>,
  aria2Enabled: () => boolean
): void {
  if (downloadHandledSessions.has(session)) return
  downloadHandledSessions.add(session)

  session.on('will-download', (event, item, wc) => {
    const url = item.getURL()
    const filename = item.getFilename()
    const config = getAria2Config()

    /** 回退到系统下载器：解析无冲突路径后预设保存路径，并纳入后台下载跟踪 */
    const fallbackToSystem = () => {
      if (!config.alwaysAsk && config.downloadDir) {
        try {
          // 分组目录 + 无冲突文件名（与 aria2 路径行为一致，应用默认分组模板）
          const resolved = resolveDownloadPath(config.downloadDir, filename, url, config.defaultCategory)
          // DownloadItem.setSavePath 接收完整路径，会自动创建中间目录
          item.setSavePath(join(resolved.dir, resolved.filename))
        } catch {
          // 设置失败则交给 Chromium 默认行为
        }
      }
      // 纳入系统下载跟踪：blob/data/空 URL 等也能在下载列表里看进度
      trackDownload(item)
    }

    // 自定义外部下载程序优先级最高：启用且 URL 可被外部程序获取时转交。
    // blob:/data: 等仅存在于渲染进程内存中，外部程序同样无法获取，走系统下载器。
    if (isExternalDownloaderReady() && isAria2Fetchable(url)) {
      const referer = wc && !wc.isDestroyed() ? wc.getURL() : ''
      const launched = launchExternalDownload({ url, filename, referer })
      if (launched) {
        event.preventDefault()
        return
      }
      // 启动失败（路径不存在等）：回退系统下载器，避免文件丢失
      fallbackToSystem()
      return
    }

    // 未启用 aria2，或 URL 无法被 aria2 获取（blob:/data:/空等，仅存在于渲染进程内存中）
    if (!aria2Enabled() || !isAria2Fetchable(url)) {
      fallbackToSystem()
      return
    }
    // Downloads initiated by an extension service worker have no page
    // WebContents. They cannot provide a referer/cookies context for aria2,
    // so keep them on Electron's system downloader instead of throwing here.
    if (!wc || wc.isDestroyed()) {
      fallbackToSystem()
      return
    }

    event.preventDefault()
    const referer = wc.getURL()

    void (async () => {
      try {
        if (!(await checkConnection())) {
          console.warn('[Aria2] 连接不可用，回退到系统下载器:', url)
          // 连接失败：已 preventDefault，需手动用系统下载器兜底，避免文件丢失
          fallbackToSystem()
          return
        }

        const cookies = await wc.session.cookies.get({ url })
        const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join('; ')

        if (cookieStr) {
          await addDownload(url, { filename, referer, cookies: cookieStr, headers: [], category: config.defaultCategory })
        } else {
          await addDownload(url, { filename, referer, category: config.defaultCategory })
        }

        // 按发起下载的 webContents 反查所属标签，通知渲染进程
        const win = BrowserWindow.fromWebContents(wc)
        let tabId: string | null = null
        for (const [tid, entry] of views) {
          if (entry.view.webContents === wc) {
            tabId = tid
            break
          }
        }
        if (win && !win.isDestroyed() && tabId) {
          win.webContents.send('on:download:started', { url, filename, tabId })
        }
      } catch (e) {
        console.error('[Aria2] 添加下载失败，回退到系统下载器:', url, e)
        // aria2 添加失败：已 preventDefault，需手动用系统下载器兜底，避免文件丢失
        fallbackToSystem()
      }
    })()
  })
}

function buildContextMenuItems(
  tabId: string,
  params: Electron.ContextMenuParams,
  views: Map<string, ViewEntry>,
  mainWindow: BrowserWindow | null
): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = []

  if (params.linkURL) {
    items.push({
      label: '在新标签页中打开链接',
      click: () => {
        const entry = views.get(tabId)
        if (entry && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('on:tab:open-url', entry.pageId, params.linkURL)
        }
      }
    })
    items.push({
      label: '复制链接地址',
      click: () => clipboard.writeText(params.linkURL)
    })
  }

  if (params.hasImageContents && params.srcURL) {
    items.push({
      label: '复制图片',
      click: () => {
        const entry = views.get(tabId)
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.view.webContents.copyImageAt(params.x, params.y)
        }
      }
    })
    items.push({
      label: '复制图片地址',
      click: () => clipboard.writeText(params.srcURL)
    })
    items.push({
      label: '下载图片',
      click: () => {
        const entry = views.get(tabId)
        if (entry && !entry.view.webContents.isDestroyed()) {
          // 触发 session 的 will-download，复用 aria2 / 系统下载兜底管线
          entry.view.webContents.downloadURL(params.srcURL)
        }
      }
    })
  }

  if (params.selectionText) {
    items.push({
      label: '复制',
      accelerator: 'CmdOrCtrl+C',
      click: () => {
        const entry = views.get(tabId)
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.view.webContents.copy()
        }
      }
    })
  }

  if (params.linkURL && items.length > 2) {
    items.splice(2, 0, { type: 'separator' })
  }

  return items
}
