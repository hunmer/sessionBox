import { isGoogleAuthUrl } from '../../../shared/google-login'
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
import { confirmRecordingImport, parseRecordingLink } from '../recording-links'

function isGoogleHandler(target: URL | null): boolean {
  return target?.protocol === 'https:' && target.pathname === '/__/auth/handler'
    && target.searchParams.get('providerId') === 'google.com'
    && ['signInViaPopup', 'signInViaRedirect'].includes(target.searchParams.get('authType') ?? '')
}

export function chooseGoogleLogin(win: BrowserWindow, startFromSite = false): 'chrome' | 'internal' | 'cancelled' {
  const choice = dialog.showMessageBoxSync(win, {
    type: 'question',
    title: 'Google 登录',
    message: '使用 Chrome 完成 Google 登录？',
    detail: (startFromSite ? '请在 Chrome 打开的原网站再次点击 Google 登录。' : 'SessionBox 会保留当前页面。')
      + (process.platform === 'darwin'
        ? '完成登录后，请在专用 Chrome 窗口按 ⌘Q 退出，再回到此标签同步。'
        : '完成登录后，请退出专用 Chrome 浏览器，再回到此标签同步。'),
    buttons: ['使用 Chrome', '继续在 SessionBox 登录', '取消'],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  })
  return choice === 0 ? 'chrome' : choice === 1 ? 'internal' : 'cancelled'
}

// 在创建窗口或放行导航前作出选择，保留内置登录的 POST 和 opener。
export function allowGoogleLogin(entry: ViewEntry, win: BrowserWindow, url: string, popup = false): boolean {
  // 网站拒绝弹窗后的回退可能先经过站内地址。同步或取消前，保留当前主框架。
  if (entry.googleLogin?.mode === 'chrome') return false
  const handler = isGoogleHandler(URL.parse(url))
  if (!handler && !isGoogleAuthUrl(url)) return true
  if (entry.googleLogin?.mode === 'internal') return true
  // 拒绝弹窗后，网站可能自动切换到原页登录。取消操作也要覆盖这次回退。
  if (!popup && entry.googleLogin?.mode === 'cancelled') {
    entry.googleLogin = undefined
    return false
  }
  const source = entry.view.webContents.getURL() || entry.lastNonAuthUrl || ''
  const startFromSite = handler && /^https?:\/\//.test(source) && !isGoogleHandler(URL.parse(source))
  const mode = chooseGoogleLogin(win, startFromSite)
  if (mode === 'cancelled' && !popup) return false
  // Firebase 弹窗依赖发起页面的登录状态，外部浏览器需要从站内开始。
  entry.googleLogin = { mode, url: startFromSite ? source : url, source }
  if (mode === 'chrome') win.webContents.send('on:tab:chrome-login', entry.tabId)
  return mode === 'internal'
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

  function openRecordingLink(url: string) {
    if (!canSend() || !url.startsWith('sessionbox://json')) return
    const payload = parseRecordingLink(url)
    if (payload) void confirmRecordingImport(win, payload)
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

  // 主框架登录优先。以导航和窗口生命周期为准，不猜测站点何时回退到原页。
  let redirectingToGoogle = false
  function trackLoginNavigation(url: string) {
    redirectingToGoogle = isGoogleAuthUrl(url) || isGoogleHandler(URL.parse(url))
    const child = views.get(tabId)?.googleLoginWindow
    if (redirectingToGoogle && canSend() && child && !child.isDestroyed()) child.destroy()
  }

  wc.setWindowOpenHandler(({ url, disposition, frameName }) => {
    const entry = views.get(tabId)
    if (!isWebUrl(url)) {
      openRecordingLink(url)
      return { action: 'deny' }
    }
    if (!entry || !canSend() || entry.googleLogin?.mode === 'chrome') return { action: 'deny' }
    const target = URL.parse(url)
    const login = isGoogleAuthUrl(url) || isGoogleHandler(target)
    console.log('[WebviewManager] window open requested', {
      tabId, pageId: entry.pageId, origin: target?.origin, login, disposition, frameName
    })
    if (!login) {
      // Agent 的新窗口链接留在任务标签，避免切走用户正在使用的工作区。
      if (entry.agentPopup) {
        if (target && ['http:', 'https:'].includes(target.protocol)) entry.agentPopup(url)
        return { action: 'deny' }
      }
      win.webContents.send('on:tab:open-url', entry.pageId, url, entry.lastNonAuthUrl || wc.getURL())
      return { action: 'deny' }
    }
    const source = wc.getURL()
    if (redirectingToGoogle || isGoogleAuthUrl(source) || isGoogleHandler(URL.parse(source))) {
      return { action: 'deny' }
    }
    if (entry.googleLoginWindow && !entry.googleLoginWindow.isDestroyed()) {
      entry.googleLoginWindow.show()
      entry.googleLoginWindow.focus()
      return { action: 'deny' }
    }
    if (!allowGoogleLogin(entry, win, url, true)) return { action: 'deny' }
    // 由 Chromium 创建真正的子窗口，保留 window.opener、POST 数据和站点回调。
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent: win, show: false, width: 540, height: 740, autoHideMenuBar: true,
        webPreferences: {
          session: wc.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false
        }
      }
    }
  })

  wc.on('did-create-window', (child) => {
    const entry = views.get(tabId)
    if (!entry || !canSend() || redirectingToGoogle || entry.googleLoginWindow) {
      child.destroy()
      return
    }
    entry.googleLoginWindow = child
    const popup = child.webContents
    popup.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.once('ready-to-show', () => {
      if (canSend() && !child.isDestroyed()) child.show()
    })
    let notified = false
    function notifyLogin(url: string) {
      if (notified || !isGoogleAuthUrl(url) || !canSend() || entry?.googleLoginWindow !== child) return
      notified = true
      win.webContents.send('on:tab:google-login-window', tabId, true)
    }
    popup.on('did-navigate', (_event, url) => notifyLogin(url))
    popup.on('did-fail-load', (_event, code, _reason, url, main) => {
      if (main && code !== -3 && popup.getURL() === url) notifyLogin(url)
    })
    child.once('closed', () => {
      if (entry.googleLoginWindow !== child) return
      entry.googleLoginWindow = undefined
      if (!redirectingToGoogle) entry.googleLogin = undefined
      if (notified && canSend() && !redirectingToGoogle) {
        win.webContents.send('on:tab:google-login-window', tabId, false)
      }
    })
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

  function beforeNavigation(event: { isMainFrame: boolean; preventDefault(): void }, url: string) {
    if (!isWebUrl(url)) return event.preventDefault()
    if (!event.isMainFrame || !canSend()) return
    const entry = views.get(tabId)
    if (entry && !allowGoogleLogin(entry, win, url)) {
      redirectingToGoogle = false
      event.preventDefault()
      return
    }
    trackLoginNavigation(url)
  }
  wc.on('will-navigate', (event, url) => {
    if (event.isMainFrame && !isWebUrl(url)) openRecordingLink(url)
    beforeNavigation(event, url)
  })
  wc.on('will-redirect', beforeNavigation)

  wc.on('update-target-url', (_event, url) => {
    if (canSend()) win.webContents.send('on:tab:target-url', tabId, url)
  })

  wc.on('found-in-page', (_event, result) => {
    if (canSend() && result.finalUpdate) win.webContents.send('on:tab:found-in-page', tabId, result)
  })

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
    trackLoginNavigation(url)
    const entry = views.get(tabId)
    if (entry?.view === view) entry.hasPlayedMedia = false
    if (entry && !redirectingToGoogle) {
      entry.lastNonAuthUrl = url
      if (!entry.googleLoginWindow && entry.googleLogin?.mode !== 'chrome') entry.googleLogin = undefined
    }
    pluginEventBus.emit('tab:navigated', { tabId, url })
    if (canSend()) win.webContents.send('on:tab:url-updated', tabId, url)
    onNavState()
    checkAutoMute(url)
    autoSniff(url)
  })

  wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    const entry = views.get(tabId)
    if (entry && !isGoogleAuthUrl(url)) entry.lastNonAuthUrl = url
    if (canSend()) win.webContents.send('on:tab:url-updated', tabId, url)
    onNavState()
    checkAutoMute(url)
    autoSniff(url)
  })

  wc.on('dom-ready', () => view.restoreAgentGlow())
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
    // 失败页不会触发 did-navigate。忽略已取消或已被下一次导航替换的请求。
    if (errorCode !== -3 && canSend() && views.get(tabId)?.googleLogin?.mode !== 'chrome'
      && !wc.isDestroyed() && wc.getURL() === validatedURL) {
      redirectingToGoogle = false
      if (isGoogleAuthUrl(validatedURL)) {
        win.webContents.send('on:tab:url-updated', tabId, validatedURL)
        onNavState()
      }
    }
    console.error('[WebviewManager] navigation failed', {
      tabId,
      webContentsId: wc.id,
      sessionStoragePath: wc.session.getStoragePath(),
      errorCode,
      errorDescription,
      validatedURL: URL.parse(validatedURL)?.origin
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
    if (!entry || !canSend() || !view.isVisible()) return
    entry.lastActiveAt = Date.now()
    win.webContents.send('on:tab:focused', tabId)
  }

  wc.on('focus', notifyTabFocused)

  wc.on('input-event', (_event, input) => {
    if (input.type !== 'mouseDown') return
    notifyTabFocused()
  })

  wc.on('media-started-playing', () => {
    const entry = views.get(tabId)
    if (canSend()) win.webContents.send('on:tab:media-started', tabId)
    if (entry?.view === view) entry.hasPlayedMedia = true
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

  const { frame, mediaFlags } = params
  if (params.mediaType === 'video' && frame &&
      (mediaFlags.canShowPictureInPicture || mediaFlags.isShowingPictureInPicture)) {
    const exit = mediaFlags.isShowingPictureInPicture
    const token = frame.frameToken
    items.push({
      label: exit ? '退出画中画' : '画中画播放',
      click: async () => {
        const wc = views.get(tabId)?.view.webContents
        if (!wc || wc.isDestroyed() || frame.isDestroyed() || frame.detached ||
            frame.frameToken !== token || frame.top !== wc.mainFrame) return
        // 在命中的框架中执行，保留播放器的登录态、媒体流和站点权限策略。
        const script = exit
          ? 'document.pictureInPictureElement && document.exitPictureInPicture()'
          : `(async () => {
              const videos = document.querySelectorAll('video')
              const video = videos.length === 1 ? videos[0] : document.querySelector('video:hover')
              if (video && !video.disablePictureInPicture) await video.requestPictureInPicture()
            })()`
        try {
          await frame.executeJavaScript(script, true)
        } catch (error) {
          console.warn('[WebviewManager] picture-in-picture failed', {
            tabId, exit, reason: error instanceof Error ? error.name : 'unknown'
          })
        }
      }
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
