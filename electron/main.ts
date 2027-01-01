// 必须第一个 import：profile 启动参数的 userData 重定向要先于所有服务模块执行
import { DEFAULT_PROFILE_ID, IS_PROFILE_SELECTOR, PROFILE_ID } from './bootstrap'
import { app, BrowserWindow, Menu, crashReporter, nativeImage, protocol, net, session } from 'electron'
import { configureApplicationMenu } from './services/application-menu'
import { join } from 'path'
import { initProcmConsole, shutdownProcmConsole } from './services/procm'
import { initFileLogger } from './services/logger'
import { setupUserAgent, installClientHintsRewrite } from './utils/user-agent'
import { migrateBookmarksAndPasswords } from './services/migration'
import { confirmRecordingImport } from './services/recording-links'
import { registerIpcHandlers } from './ipc'
import { registerProfileIpcHandlers } from './ipc/profile'
import { registerDownloadIpcHandlers } from './ipc/download'
import { webviewManager, BLOCKED_SCHEMES } from './services/webview-manager'
import { prepareUserScriptPreferences } from './services/extensions'
import { listExtensions, getWindowState, setWindowState, getDefaultWindowState, getTabFreezeMinutes, getMinimizeOnClose, getMcpEnabled, getPageById } from './services/store'
import type { WindowState } from './services/store'
import { getAutoUpdater } from './composables/useAutoUpdater'
import { disableAllExtensions, initCrashGuard, markCleanQuit } from './services/crash-guard'
import { getProfile, touchProfile } from './services/profile-registry'
import { registerGlobalShortcuts, unregisterGlobalShortcuts, handleBeforeInputEvent } from './services/shortcut-manager'
import { trayManager } from './services/tray'
import { trayWindowManager } from './services/tray-window'
import { pluginManager } from './services/plugin-manager'
import { mcpServerService } from './services/mcp/server'
import { ensureWindowsBrowserRegistration } from './services/default-browser'
import { ensureIconDir, getCachedIconPath, fetchAndCacheFavicon, getSiteIconsDir } from './services/favicon-cache'
import { electronApp, optimizer } from '@electron-toolkit/utils'

// 节流函数
function throttle<T extends (...args: any[]) => void>(fn: T, delay: number): T {
  let timer: NodeJS.Timeout | null = null
  return ((...args: Parameters<T>) => {
    if (timer) return
    timer = setTimeout(() => {
      fn(...args)
      timer = null
    }, delay)
  }) as T
}

// 文件日志先于 procm console 接管初始化：无论 procm 是否托管，console 输出都同步落盘
initFileLogger()

// procm-mcp 托管启动时把 console 转发到 procm 控制台（需尽早调用以捕获后续输出）
initProcmConsole()

// 本地崩溃报告：minidump 落在 app.getPath('crashDumps')（默认 userData/Crashpad），不上传
crashReporter.start({ uploadToServer: false })

// 在 app ready 之前设置 UA
setupUserAgent()

process.on('uncaughtException', (error) => {
  console.error('[Main] uncaughtException', {
    name: error.name,
    message: error.message,
    stack: error.stack
  })
})

process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error
    ? { name: reason.name, message: reason.message, stack: reason.stack }
    : { reason: String(reason) }
  console.error('[Main] unhandledRejection', error)
})

// 注册自定义协议，用于加载账号图标和扩展图标（必须在 app ready 前调用）
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'account-icon',
    privileges: { bypassCSP: true, stream: true, supportFetchAPI: true }
  },
  {
    scheme: 'extension-icon',
    privileges: { bypassCSP: true, stream: true, supportFetchAPI: true }
  },
  {
    scheme: 'site-icon',
    privileges: { bypassCSP: true, stream: true, supportFetchAPI: true }
  },
  {
    scheme: 'screenshot',
    privileges: { bypassCSP: true, stream: true, supportFetchAPI: true }
  },
  {
    scheme: 'wallpaper',
    privileges: { bypassCSP: true, stream: true, supportFetchAPI: true }
  }
])

// 注册 sessionbox:// 深度链接协议
app.setAsDefaultProtocolClient('sessionbox')

if (process.platform === 'win32') {
  ensureWindowsBrowserRegistration()
}

/** 处理 sessionbox:// 协议 URL */
const pendingProtocolUrls = new Set<string>()
const startupProtocol = process.argv.find(arg => arg.startsWith('sessionbox://'))
if (startupProtocol) pendingProtocolUrls.add(startupProtocol)

function handleProtocolUrl(url: string, loaded = false): void {
  try {
    const win = webviewManager.getMainWindow()
    if (!win || win.isDestroyed() || (!loaded && win.webContents.isLoading())) {
      pendingProtocolUrls.add(url)
      return
    }
    const parsed = new URL(url)
    if (parsed.host === 'openContainer') {
      const containerId = parsed.searchParams.get('id')
      if (!containerId) return
      const win = BrowserWindow.getAllWindows()[0]
      if (win) {
        if (win.isMinimized()) win.restore()
        win.focus()
        win.webContents.send('open-container', containerId)
      }
    } else if (parsed.host === 'json') {
      const rawData = parsed.searchParams.get('data')
      if (!rawData) return
      const data = JSON.parse(rawData) as { action?: unknown; pageId?: unknown; mode?: unknown; preset?: unknown }
      if (data?.action === 'importRecording') {
        if (parsed.pathname && parsed.pathname !== '/') return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        void confirmRecordingImport(win, data)
        return
      }
      if (data.action !== 'openPage' || typeof data.pageId !== 'string') return
      const mode = data.mode
      if (mode !== 'app' && mode !== 'window' && mode !== 'taskbar-desktop' && mode !== 'taskbar-mobile') return
      const page = getPageById(data.pageId)
      if (!page) return
      if (mode === 'window') {
        trayWindowManager.openInNewWindow(page, true)
      } else if (mode === 'taskbar-desktop' || mode === 'taskbar-mobile') {
        const tray = trayManager.getTray?.()
        if (tray) trayWindowManager.openAtTaskbar(tray, page, mode === 'taskbar-mobile' ? 'mobile' : 'desktop', { startHidden: true })
        else console.warn('[Main] tray 未就绪，无法打开任务栏页面')
      } else {
        if (win.isMinimized()) win.restore()
        win.focus()
        win.webContents.send('on:tray:openInApp', page.id)
      }
    }
  } catch {
    console.error('协议 URL 解析失败')
  }
}

/** 处理外部 http/https URL（默认浏览器功能） */
function handleExternalUrl(url: string): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
  // 通知渲染进程使用默认容器打开新 tab
  win.webContents.send('on:open-external-url', url)
}

// 单实例锁：防止多开，同时用于接收深度链接
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  // Windows: 协议 URL 通过 second-instance 事件传入（应用已在运行时）
  app.on('second-instance', (_e, argv) => {
    const protocolUrl = argv.find((arg) => arg.startsWith('sessionbox://'))
    if (protocolUrl) {
      handleProtocolUrl(protocolUrl)
      return
    }
    // 处理外部 http/https 链接（默认浏览器功能）
    const externalUrl = argv.find((arg) => arg.startsWith('http://') || arg.startsWith('https://'))
    if (externalUrl) {
      handleExternalUrl(externalUrl)
      return
    }
    // 同一 profile 重复启动：聚焦已有窗口（各 profile userData 不同，不会走到这里互相干扰）
    const existing = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
    if (existing) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
    }
  })

  // macOS: 外部 URL 通过 open-url 事件传入
  app.on('open-url', (event, url: string) => {
    event.preventDefault()
    if (url.startsWith('http://') || url.startsWith('https://')) {
      handleExternalUrl(url)
    } else if (url.startsWith('sessionbox://')) {
      handleProtocolUrl(url)
    }
  })

  let isQuitting = false

  // 崩溃哨兵：上次异常退出时禁用全部扩展，避免扩展再次把主进程带崩形成闪退循环
  let crashGuardDisabledCount = 0
  if (!IS_PROFILE_SELECTOR && initCrashGuard()) {
    crashGuardDisabledCount = disableAllExtensions()
    if (crashGuardDisabledCount > 0) {
      console.warn(
        `[CrashGuard] 检测到上次异常退出，已自动禁用 ${crashGuardDisabledCount} 个扩展（可在设置中重新启用）`
      )
    }
  }

  app.on('before-quit', () => {
    isQuitting = true
    markCleanQuit()
    shutdownProcmConsole()
    mcpServerService.stop().catch((error) => {
      console.error('[Main] Failed to stop MCP server:', error)
    })
    pluginManager.shutdown()
    trayWindowManager.destroyAll(true)
  })

  // 主窗口最小尺寸（默认 1280x800）
  const MIN_WINDOW_WIDTH = 800
  const MIN_WINDOW_HEIGHT = 600

  /** 校验保存的窗口大小：无效或小于最小尺寸时恢复默认值 */
  function sanitizeWindowState(state: WindowState): WindowState {
    const sizeValid =
      Number.isFinite(state.width) &&
      Number.isFinite(state.height) &&
      state.width >= MIN_WINDOW_WIDTH &&
      state.height >= MIN_WINDOW_HEIGHT
    if (sizeValid) return state

    console.warn(
      `[Main] 窗口大小配置异常（${state.width}x${state.height}），恢复默认值`
    )
    const defaults = getDefaultWindowState()
    const sanitized = { ...state, width: defaults.width, height: defaults.height }
    setWindowState(sanitized)
    return sanitized
  }

  function createWindow(): void {
    configureApplicationMenu(Menu)
    console.info('[Shortcut] 默认应用菜单已移除', { defaultCloseAccelerator: false })
    const iconPath = app.isPackaged
      ? join(process.resourcesPath, 'icon.png')
      : join(__dirname, '../../resources/icon.png')

    // Profiles 选择页：固定小窗、居中、不可缩放，不读写主窗口状态
    const windowState = IS_PROFILE_SELECTOR ? null : sanitizeWindowState(getWindowState())

    const mainWindow = new BrowserWindow({
      width: IS_PROFILE_SELECTOR ? 760 : windowState!.width,
      height: IS_PROFILE_SELECTOR ? 560 : windowState!.height,
      minWidth: IS_PROFILE_SELECTOR ? 480 : MIN_WINDOW_WIDTH,
      minHeight: IS_PROFILE_SELECTOR ? 400 : MIN_WINDOW_HEIGHT,
      ...(IS_PROFILE_SELECTOR
        ? { resizable: false, maximizable: false }
        : { x: windowState!.x, y: windowState!.y }),
      show: false,
      autoHideMenuBar: true,
      frame: false,
      transparent: true,
      icon: nativeImage.createFromPath(iconPath),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        webviewTag: true
      }
    })

    // 如果保存的状态是最大化，则恢复
    if (!IS_PROFILE_SELECTOR && windowState!.isMaximized) {
      mainWindow.maximize()
    }

    // 初始化 WebContentsView 管理器
    webviewManager.setMainWindow(mainWindow)

    // 暴露到 global 以便浏览器交互 IPC 处理器访问
    ;(global as any).__webviewManager = webviewManager

    // 初始化自动更新器主窗口引用
    getAutoUpdater().setMainWindow(mainWindow)

    mainWindow.on('ready-to-show', () => {
      mainWindow.show()
    })

    // 通知渲染进程窗口最大化状态变化
    mainWindow.on('maximize', () => {
      mainWindow.webContents.send('on:window:maximized')
      if (IS_PROFILE_SELECTOR) return
      // 同步保存最大化状态
      const state = getWindowState()
      setWindowState({ ...state, isMaximized: true })
    })
    mainWindow.on('unmaximize', () => {
      mainWindow.webContents.send('on:window:unmaximized')
      if (IS_PROFILE_SELECTOR) return
      const state = getWindowState()
      setWindowState({ ...state, isMaximized: false })
    })

    // 节流保存窗口状态（位置和大小变化时）
    const saveWindowBounds = throttle(() => {
      if (IS_PROFILE_SELECTOR || mainWindow.isDestroyed() || mainWindow.isMaximized()) return
      const bounds = mainWindow.getBounds()
      const state = getWindowState()
      setWindowState({
        ...state,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height
      })
    }, 500)

    mainWindow.on('resize', saveWindowBounds)
    mainWindow.on('move', saveWindowBounds)

    // 窗口关闭时隐藏到托盘或直接退出（取决于用户设置）
    mainWindow.on('close', (e) => {
      console.info('[Window] close requested', {
        timestamp: new Date().toISOString(),
        windowId: mainWindow.id,
        isQuitting,
        activeTabId: webviewManager.getActiveTabId(),
        minimizeOnClose: getMinimizeOnClose()
      })
      // 选择页进程：直接关闭退出，不进托盘也不保存主窗口状态
      if (IS_PROFILE_SELECTOR) return
      if (!isQuitting) {
        const shouldMinimize = getMinimizeOnClose()
        if (shouldMinimize) {
          e.preventDefault()
          if (!mainWindow.isMaximized()) {
            const bounds = mainWindow.getBounds()
            const state = getWindowState()
            setWindowState({
              ...state,
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height
            })
          }
          mainWindow.hide()
          return
        }
        // minimizeOnClose 为 false 时，允许默认关闭行为
        // isQuitting 仍为 false，但窗口关闭后会触发 window-all-closed
      }
      // 真正退出时保存状态
      if (!mainWindow.isMaximized()) {
        const bounds = mainWindow.getBounds()
        const state = getWindowState()
        setWindowState({
          ...state,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height
        })
      }
    })

    // 窗口已销毁后清理 WebContentsView
    mainWindow.on('closed', () => {
      webviewManager.destroyAll()
    })

    // 拦截本地快捷键（禁用 Ctrl+R 刷新、Ctrl+W 关闭等系统默认行为）
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (handleBeforeInputEvent(input, mainWindow.webContents)) {
        event.preventDefault()
      }
    })

    // 首次启动时处理协议 URL（例如从桌面快捷方式启动）
    mainWindow.webContents.on('did-finish-load', () => {
      const urls = [...pendingProtocolUrls]
      pendingProtocolUrls.clear()
      for (const url of urls) handleProtocolUrl(url, true)
    })

    // 首次启动时处理外部 http/https 链接（默认浏览器功能）
    const externalUrl = process.argv.find((arg) => arg.startsWith('http://') || arg.startsWith('https://'))
    if (externalUrl) {
      mainWindow.webContents.once('did-finish-load', () => {
        handleExternalUrl(externalUrl)
      })
    }

    if (process.env.ELECTRON_RENDERER_URL) {
      if (IS_PROFILE_SELECTOR) {
        const url = new URL(process.env.ELECTRON_RENDERER_URL)
        url.searchParams.set('view', 'profile-selector')
        mainWindow.loadURL(url.toString())
      } else {
        mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
      }
    } else {
      mainWindow.loadFile(
        join(__dirname, '../renderer/index.html'),
        IS_PROFILE_SELECTOR ? { query: { view: 'profile-selector' } } : undefined
      )
    }
  }

  app.whenReady().then(() => {
    prepareUserScriptPreferences()
    electronApp.setAppUserModelId('com.session-box')

    // 默认 session 的 Client Hints 改写（容器分区的在各视图创建时安装）
    installClientHintsRewrite(session.defaultSession)

    ensureWindowsBrowserRegistration()

    // 迁移 bookmark/password 数据到独立 JsonStore（选择页进程数据目录为空，跳过）
    if (!IS_PROFILE_SELECTOR) {
      migrateBookmarksAndPasswords()
    }

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    // 注册所有 IPC 处理器
    registerIpcHandlers()
    registerDownloadIpcHandlers()
    registerProfileIpcHandlers(() => BrowserWindow.getAllWindows().find((win) => !win.isDestroyed()) ?? null)

    // 初始化插件系统（选择页进程不加载插件，避免端口/后台进程冲突）
    if (!IS_PROFILE_SELECTOR) {
      pluginManager.loadAll()
    }

    // 初始化标签冻结定时器
    webviewManager.setFreezeMinutes(getTabFreezeMinutes())

    // 注册 account-icon:// 协议，从 userData/container-icons/ 目录提供文件
    const iconDir = join(app.getPath('userData'), 'container-icons')
    protocol.handle('account-icon', (request) => {
      const url = new URL(request.url)
      const fileName = decodeURIComponent(url.host + url.pathname).replace(/\/+$/, '')
      return net.fetch(`file://${join(iconDir, fileName).replace(/\\/g, '/')}`)
    })

    // 注册 extension-icon:// 协议，通过扩展 ID 查找并返回扩展图标文件
    protocol.handle('extension-icon', (request) => {
      const extensionId = decodeURIComponent(request.url.replace('extension-icon://', ''))
      const extension = listExtensions().find((e) => e.id === extensionId)
      if (!extension?.icon) return new Response('Not found', { status: 404 })
      return net.fetch(`file://${extension.icon.replace(/\\/g, '/')}`)
    })

    // 注册 screenshot:// 协议，从 userData/ai-screenshots/ 提供截图文件
    const screenshotDir = join(app.getPath('userData'), 'ai-screenshots')
    protocol.handle('screenshot', (request) => {
      const filename = decodeURIComponent(request.url.replace('screenshot://', '')).replace(/\/+$/, '')
      if (!filename) return new Response('Bad request', { status: 400 })
      return net.fetch(`file://${join(screenshotDir, filename).replace(/\\/g, '/')}`)
    })

    // 注册 wallpaper:// 协议，从 userData/wallpapers/ 目录提供壁纸文件
    const wallpaperDir = join(app.getPath('userData'), 'wallpapers')
    protocol.handle('wallpaper', (request) => {
      const filename = decodeURIComponent(request.url.replace('wallpaper://', '')).replace(/\/+$/, '')
      if (!filename) return new Response('Bad request', { status: 400 })
      return net.fetch(`file://${join(wallpaperDir, filename).replace(/\\/g, '/')}`)
    })

    // 注册 site-icon:// 协议，从本地缓存提供网站图标，缓存未命中时自动下载
    ensureIconDir()
    protocol.handle('site-icon', async (request) => {
      // 剥离查询参数（?v=xxx 用于浏览器缓存失效）
      const raw = decodeURIComponent(request.url.replace('site-icon://', '')).replace(/\/+$/, '')
      const domain = raw.split('?')[0]
      if (!domain) return new Response('Bad request', { status: 400 })

      // 优先从本地缓存查找
      const cachedPath = getCachedIconPath(domain)
      if (cachedPath) {
        return net.fetch(`file://${cachedPath.replace(/\\/g, '/')}`)
      }

      // 缓存未命中，按策略下载并缓存（始终返回有效路径）
      const filePath = await fetchAndCacheFavicon(domain)
      return net.fetch(`file://${filePath.replace(/\\/g, '/')}`)
    })

    // 注册已知第三方协议的空处理器，防止网站唤起外部应用时系统弹出"打开方式"对话框
    for (const scheme of BLOCKED_SCHEMES) {
      protocol.handle(scheme, () => new Response(null, { status: 204 }))
    }

    createWindow()

    // 初始化系统托盘（createWindow 内部创建 mainWindow，需要在这里获取引用）
    const mainWindow = BrowserWindow.getAllWindows()[0]
    if (mainWindow) {
      if (!IS_PROFILE_SELECTOR) {
        trayManager.init(mainWindow)
        pluginManager.setMainWindow(mainWindow)

        // 非 profile 进程窗口标题带 profile 名，多开时便于区分
        if (PROFILE_ID !== DEFAULT_PROFILE_ID) {
          touchProfile(PROFILE_ID)
          const profileName = getProfile(PROFILE_ID)?.name ?? PROFILE_ID
          mainWindow.webContents.once('did-finish-load', () => {
            if (!mainWindow.isDestroyed()) mainWindow.setTitle(`SessionBox - ${profileName}`)
          })
        }

        // 崩溃哨兵禁用了扩展时通知渲染进程展示提示
        if (crashGuardDisabledCount > 0) {
          mainWindow.webContents.once('did-finish-load', () => {
            if (!mainWindow.isDestroyed()) {
              mainWindow.webContents.send('on:crash-guard:extensions-disabled', {
                count: crashGuardDisabledCount
              })
            }
          })
        }
      }
    }

    // 注册全局快捷键（选择页进程不注册）
    if (!IS_PROFILE_SELECTOR) {
      registerGlobalShortcuts()
    }

    // 启动 MCP Server（如果已启用）
    if (!IS_PROFILE_SELECTOR && getMcpEnabled()) {
      mcpServerService.start().catch((error) => {
        console.error('[Main] Failed to start MCP server:', error)
      })
    }

    // 启动 3 秒后自动检查更新
    if (!IS_PROFILE_SELECTOR) {
      setTimeout(() => {
        const autoUpdater = getAutoUpdater()
        autoUpdater.initUpdateSource()
        console.log('[Main] 开始检查更新...')
        autoUpdater.checkForUpdates()
      }, 3000)
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    unregisterGlobalShortcuts()
    // 选择页进程：窗口关闭即退出；当 minimizeOnClose 关闭时，窗口关闭即退出应用
    if (IS_PROFILE_SELECTOR || !getMinimizeOnClose()) {
      app.quit()
    }
    // 最小化到托盘模式：用户通过 Tray 菜单退出
  })
}
