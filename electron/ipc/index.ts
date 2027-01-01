import { ipcMain, BrowserWindow, dialog, app, shell, nativeTheme, screen, nativeImage } from 'electron'
import { join, basename, extname } from 'path'
import { copyFileSync, mkdirSync, existsSync, unlinkSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { execFileSync, execSync } from 'child_process'
import { randomUUID } from 'node:crypto'
import {
  listGroups,
  createGroup,
  updateGroup,
  deleteGroup,
  reorderGroups,
  reorderContainers,
  listContainers,
  createContainer,
  updateContainer,
  deleteContainer,
  getContainerById,
  listWorkspaces,
  createWorkspace,
  updateWorkspace,
  deleteWorkspace,
  reorderWorkspaces,
  getTabFreezeMinutes,
  setTabFreezeMinutes,
  getDefaultContainerId,
  setDefaultContainerId,
  getMinimizeOnClose,
  setMinimizeOnClose,
  getNativeThemeSource,
  setNativeThemeSource,
  getAskContainerOnOpen,
  setAskContainerOnOpen,
  getDefaultWorkspaceId,
  setDefaultWorkspaceId,
  getSessionApiSettings,
  setSessionApiSettings,
  getMutedSites,
  setMutedSites,
  addMutedSite,
  removeMutedSite,
  listPages,
  createPage,
  updatePage,
  deletePage,
  reorderPages,
  getPageById,
  getPagesByContainer,
  migrateContainersToPages,
  migrateTabContainerIdToPageId
} from '../services/store'
import {
  listBookmarks,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  reorderBookmarks,
  batchCreateBookmarks,
  listBookmarkFolders,
  createBookmarkFolder,
  updateBookmarkFolder,
  deleteBookmarkFolder,
  reorderBookmarkFolders,
  batchCreateBookmarkFolders,
  batchDeleteBookmarks,
  deleteEmptyBookmarkFolders
} from '../services/bookmark-store'
import {
  listPasswords,
  listPasswordsBySite,
  createPassword,
  updatePassword,
  deletePassword,
  clearAllPasswords
} from '../services/password-store'
import {
  listSearchEngines,
  setSearchEngines,
  getDefaultSearchEngineId,
  setDefaultSearchEngineId,
  getRestoreLastUrl,
  setRestoreLastUrl,
  getTabImplementation,
  setTabImplementation
} from '../services/store'
import type { Container, Group, Bookmark as BookmarkType, Workspace, BookmarkFolder, Page, PasswordEntry, SearchEngine } from '../services/store'
import { registerMediaHandlers } from './media'
import { registerTabIpcHandlers } from './tab'
import { registerProxyIpcHandlers } from './proxy'
import { registerUpdaterIpc } from './updater'
import { registerExtensionHandlers } from './extensions'
import { registerShortcutIpcHandlers } from './shortcut'
import { registerBookmarkCheckIpc } from './bookmark-check'
import { registerSplitIpcHandlers } from './split'
import { webviewManager } from '../services/webview-manager'
import { registerSnifferIpcHandlers } from './sniffer'
import { pluginEventBus } from '../services/plugin-event-bus'
import { registerPluginIpcHandlers } from './plugin'
import { registerMcpIpcHandlers } from './mcp'
import { registerChatIpcHandlers } from './chat'
import { registerAIProviderIpcHandlers } from './ai-provider'
import { isDefaultBrowser, setDefaultBrowser } from '../services/default-browser'
import { listSkills, searchSkill, readSkill, writeSkill, deleteSkill } from '../services/skill-store'
import { registerDebuggerIpcHandlers } from './debugger'
import { registerSiteDataIpc } from './site-data'
import { registerDataIpc } from './data'
import { registerSyncIpc } from './sync'
import { getCachedIconPath } from '../services/favicon-cache'
import { getExternalAuthProfileDirs } from '../services/external-auth-cdp'

/** 容器图标存储目录 */
const iconDir = join(app.getPath('userData'), 'container-icons')

/** 为桌面快捷方式生成不覆盖已有文件的路径。 */
function getUniqueShortcutPath(desktopPath: string, name: string, extension = '.url'): string {
  const safeName = (name || 'SessionBox').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'SessionBox'
  let path = join(desktopPath, `${safeName}${extension}`)
  let index = 2
  while (existsSync(path)) {
    path = join(desktopPath, `${safeName} (${index++})${extension}`)
  }
  return path
}

/** 在 macOS 上编译一个通过自定义协议链接启动的 AppleScript 应用。 */
function createAppleScriptShortcut(shortcutPath: string, protocolUrl: string): void {
  const escapedUrl = protocolUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const script = `tell application "System Events"
  open location "${escapedUrl}"
end tell
`
  const tempScriptPath = join(app.getPath('temp'), `sessionbox-shortcut-${randomUUID()}.scpt`)

  try {
    writeFileSync(tempScriptPath, script, 'utf-8')
    execFileSync('osacompile', ['-o', shortcutPath, tempScriptPath], { timeout: 10000 })
  } catch (error) {
    if (existsSync(shortcutPath)) rmSync(shortcutPath, { recursive: true, force: true })
    throw error
  } finally {
    if (existsSync(tempScriptPath)) unlinkSync(tempScriptPath)
  }
}

/** 将网页或自定义图标写入 AppleScript 应用包。失败时保留系统默认图标。 */
function setAppleScriptShortcutIcon(shortcutPath: string, icon?: string, pageUrl?: string): void {
  let sourcePath: string | null = null
  if (icon?.startsWith('img:')) {
    const customPath = join(iconDir, icon.slice(4))
    if (existsSync(customPath)) sourcePath = customPath
  }
  if (!sourcePath && pageUrl) {
    try {
      sourcePath = getCachedIconPath(new URL(pageUrl).hostname)
    } catch { /* 忽略无效或内部页面 URL */ }
  }
  if (!sourcePath) return

  const iconPath = join(shortcutPath, 'Contents', 'Resources', 'applet.icns')
  const iconsetPath = join(app.getPath('temp'), `sessionbox-icon-${randomUUID()}.iconset`)
  const normalizedIconPath = join(app.getPath('temp'), `sessionbox-icon-${randomUUID()}.png`)
  try {
    const image = nativeImage.createFromPath(sourcePath)
    const iconSourcePath = image.isEmpty() ? sourcePath : normalizedIconPath
    if (!image.isEmpty()) writeFileSync(normalizedIconPath, image.toPNG())
    mkdirSync(iconsetPath, { recursive: true })
    const iconSizes = [16, 32, 128, 256, 512]
    for (const size of iconSizes) {
      execFileSync('sips', ['--resampleHeightWidth', String(size), String(size), iconSourcePath, '--out', join(iconsetPath, `icon_${size}x${size}.png`)], { timeout: 10000, stdio: 'ignore' })
      execFileSync('sips', ['--resampleHeightWidth', String(size * 2), String(size * 2), iconSourcePath, '--out', join(iconsetPath, `icon_${size}x${size}@2x.png`)], { timeout: 10000, stdio: 'ignore' })
    }
    execFileSync('iconutil', ['-c', 'icns', iconsetPath, '-o', iconPath], { timeout: 10000, stdio: 'ignore' })
  } catch {
    // favicon 格式不受 sips 支持时，保留 osacompile 的默认图标
  } finally {
    if (existsSync(iconsetPath)) rmSync(iconsetPath, { recursive: true, force: true })
    if (existsSync(normalizedIconPath)) unlinkSync(normalizedIconPath)
  }
}

/** 刷新 AppleScript 应用的 bundle 元数据，避免 Finder 复用默认脚本图标缓存。 */
function refreshAppleScriptShortcutRegistration(shortcutPath: string): void {
  const infoPath = join(shortcutPath, 'Contents', 'Info.plist')
  const defaultAssetCatalogPath = join(shortcutPath, 'Contents', 'Resources', 'Assets.car')
  const bundleId = `com.sessionbox.shortcut.${randomUUID()}`
  const lsregisterPath = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
  try {
    if (existsSync(defaultAssetCatalogPath)) rmSync(defaultAssetCatalogPath, { force: true })
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Delete :CFBundleIconName', infoPath], { stdio: 'ignore' })
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :CFBundleIdentifier string ${bundleId}`, infoPath], { stdio: 'ignore' })
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIconFile applet.icns', infoPath], { stdio: 'ignore' })
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', shortcutPath], { stdio: 'ignore' })
    execFileSync('/usr/bin/touch', [shortcutPath], { stdio: 'ignore' })
    execFileSync(lsregisterPath, ['-f', shortcutPath], { stdio: 'ignore' })
  } catch {
    // 非 macOS 或系统工具不可用时不影响快捷方式本身使用
  }
}

/** 将本地图标转换为 Windows 快捷方式可用的 ICO，失败时返回应用图标。 */
function resolveShortcutIcon(icon?: string, pageUrl?: string): string {
  let iconFile = process.execPath.replace(/\\/g, '/')
  if (!icon?.startsWith('img:')) {
    try {
      const domain = pageUrl ? new URL(pageUrl).hostname : ''
      const cachedIcon = domain ? getCachedIconPath(domain) : null
      if (cachedIcon) {
        const converted = convertImageToIco(cachedIcon)
        if (converted) return converted
      }
    } catch { /* 页面可能是 about:blank 或内部协议 */ }
    return iconFile
  }

  const imgName = icon.slice(4)
  const imgPath = join(iconDir, imgName)
  if (!existsSync(imgPath) || imgName.toLowerCase().endsWith('.svg')) return iconFile

  const converted = convertImageToIco(imgPath)
  return converted || iconFile
}

function convertImageToIco(imgPath: string): string | null {
  const icoPath = join(iconDir, imgPath.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '.ico'))
  if (!existsSync(icoPath)) {
    try {
      const psScript = `
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${imgPath}')
$icon = [System.Drawing.Icon]::FromHandle($img.GetHicon())
$stream = [System.IO.FileStream]::new('${icoPath}', 'Create')
$icon.Save($stream)
$stream.Close()
$img.Dispose()`
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64')
      execSync(`powershell -NoProfile -EncodedCommand ${encoded}`, { windowsHide: true, timeout: 5000 })
    } catch {
      return null
    }
  }
  return existsSync(icoPath) ? icoPath.replace(/\\/g, '/') : null
}

/** 按当前平台创建桌面快捷方式。 */
function createDesktopShortcut(name: string, protocolUrl: string, icon?: string, pageUrl?: string): string {
  const desktopPath = app.getPath('desktop')

  if (process.platform === 'darwin') {
    const shortcutPath = getUniqueShortcutPath(desktopPath, name, '.app')
    createAppleScriptShortcut(shortcutPath, protocolUrl)
    setAppleScriptShortcutIcon(shortcutPath, icon, pageUrl)
    refreshAppleScriptShortcutRegistration(shortcutPath)
    return shortcutPath
  }

  const shortcutPath = getUniqueShortcutPath(desktopPath, name)
  const content = [
    '[InternetShortcut]',
    `URL=${protocolUrl}`,
    `IconFile=${resolveShortcutIcon(icon, pageUrl)}`,
    'IconIndex=0',
    ''
  ].join('\r\n')
  writeFileSync(shortcutPath, content, 'utf-8')
  return shortcutPath
}

// ====== 分组注册函数 ======

/** 工作区 IPC */
function registerWorkspaceIpc(): void {
  ipcMain.handle('workspace:list', () => listWorkspaces())
  ipcMain.handle('workspace:create', (_e, title: string, color: string, icon?: string) => createWorkspace(title, color, icon))
  ipcMain.handle('workspace:update', (_e, id: string, data: Partial<Omit<Workspace, 'id'>>) =>
    updateWorkspace(id, data)
  )
  ipcMain.handle('workspace:delete', (_e, id: string) => deleteWorkspace(id))
  ipcMain.handle('workspace:reorder', (_e, workspaceIds: string[]) => reorderWorkspaces(workspaceIds))
}

/** 分组 IPC */
function registerGroupIpc(): void {
  ipcMain.handle('group:list', () => listGroups())
  ipcMain.handle('group:create', (_e, name: string, color?: string, workspaceId?: string, proxyId?: string, icon?: string) => createGroup(name, color, workspaceId, proxyId, icon))
  ipcMain.handle('group:update', (_e, id: string, data: Partial<Omit<Group, 'id'>>) =>
    updateGroup(id, data)
  )
  ipcMain.handle('group:delete', (_e, id: string) => deleteGroup(id))
  ipcMain.handle('group:reorder', (_e, groupIds: string[]) => reorderGroups(groupIds))
}

/** 容器 IPC（含图标上传、桌面快捷方式） */
function registerContainerIpc(): void {
  ipcMain.handle('container:list', () => listContainers())
  ipcMain.handle('container:create', (_e, data: Omit<Container, 'id'>) => createContainer(data))

  ipcMain.handle('container:update', (_e, id: string, data: Partial<Omit<Container, 'id'>>) =>
    updateContainer(id, data)
  )

  ipcMain.handle('container:delete', (_e, id: string) => {
    // 检查是否为默认容器
    if (id === 'default') {
      throw new Error('默认容器不可删除')
    }

    // 清理该容器的自定义图标文件
    const container = getContainerById(id)
    if (container?.icon?.startsWith('img:')) {
      const filePath = join(iconDir, container.icon.slice(4))
      if (existsSync(filePath)) unlinkSync(filePath)
    }

    // 清理该容器的 partition 目录
    const partitionPath = join(app.getPath('userData'), 'Partitions', `persist:container-${id}`)
    if (existsSync(partitionPath)) rmSync(partitionPath, { recursive: true })

    // 清理该容器在 Chrome/Edge 中持久化的外部登录专用 Profile。
    for (const profilePath of getExternalAuthProfileDirs(id)) {
      if (!existsSync(profilePath)) continue
      try {
        rmSync(profilePath, { recursive: true, force: true })
      } catch (error) {
        console.warn('[ExternalAuthCDP] 专用 Profile 正在使用，暂未清理', { profilePath, error })
      }
    }

    // 将关联此容器的 Page 的 containerId 置空
    const affectedPages = getPagesByContainer(id)
    for (const page of affectedPages) {
      updatePage(page.id, { containerId: undefined })
    }

    deleteContainer(id)
  })

  ipcMain.handle('container:reorder', (_e, containerIds: string[]) => reorderContainers(containerIds))

  /** 创建桌面快捷方式，使用 sessionbox:// 协议打开容器 */
  ipcMain.handle('container:createDesktopShortcut', (_e, containerId: string) => {
    const container = getContainerById(containerId)
    if (!container) throw new Error(`容器 ${containerId} 不存在`)

    const protocolUrl = `sessionbox://openContainer?id=${container.id}`
    return createDesktopShortcut(container.name, protocolUrl, container.icon)
  })

  /** 选择图片并保存到本地图标目录，返回图标标识（img:文件名） */
  ipcMain.handle('container:uploadIcon', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择容器图标',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
      properties: ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) return null

    // 确保图标目录存在
    if (!existsSync(iconDir)) mkdirSync(iconDir, { recursive: true })

    const srcPath = result.filePaths[0]
    const ext = srcPath.split('.').pop() || 'png'
    const fileName = `${randomUUID()}.${ext}`
    const destPath = join(iconDir, fileName)

    copyFileSync(srcPath, destPath)
    return `img:${fileName}`
  })

  /** 从在线 URL 下载图片并保存为容器图标，返回图标标识（img:文件名） */
  ipcMain.handle('container:uploadIconFromUrl', async (_event, url: string) => {
    if (!url || typeof url !== 'string') return null

    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/133.0.0.0' },
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) return null

      const contentType = response.headers.get('content-type') || ''
      const extMap: Record<string, string> = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/gif': 'gif',
        'image/webp': 'webp',
        'image/svg+xml': 'svg',
      }
      const ext = extMap[contentType] || 'png'

      if (!existsSync(iconDir)) mkdirSync(iconDir, { recursive: true })

      const fileName = `${randomUUID()}.${ext}`
      const destPath = join(iconDir, fileName)
      const buffer = Buffer.from(await response.arrayBuffer())
      writeFileSync(destPath, buffer)

      return `img:${fileName}`
    } catch {
      return null
    }
  })
}

/** 页面管理 IPC */
function registerPageIpc(): void {
  ipcMain.handle('page:list', () => listPages())
  ipcMain.handle('page:create', (_e, data: Omit<Page, 'id'>) => createPage(data))
  ipcMain.handle('page:update', (_e, id: string, data: Partial<Omit<Page, 'id'>>) => updatePage(id, data))
  ipcMain.handle('page:delete', (_e, id: string) => deletePage(id))
  ipcMain.handle('page:reorder', (_e, pageIds: string[]) => reorderPages(pageIds))
  ipcMain.handle('page:createDesktopShortcut', (_e, pageId: string, mode: 'app' | 'window' | 'taskbar-desktop' | 'taskbar-mobile') => {
    const page = getPageById(pageId)
    if (!page) throw new Error(`页面 ${pageId} 不存在`)
    if (!['app', 'window', 'taskbar-desktop', 'taskbar-mobile'].includes(mode)) throw new Error(`无效的打开模式: ${mode}`)
    const payload = JSON.stringify({ action: 'openPage', pageId: page.id, mode })
    const protocolUrl = `sessionbox://json?data=${encodeURIComponent(payload)}`
    return createDesktopShortcut(page.name, protocolUrl, page.icon, page.url)
  })
}

/** 书签 IPC（含导入导出） */
function registerBookmarkIpc(): void {
  ipcMain.handle('bookmark:list', () => listBookmarks())

  ipcMain.handle('bookmark:create', (_e, data: Omit<BookmarkType, 'id'>) =>
    createBookmark(data)
  )

  ipcMain.handle('bookmark:update', (_e, id: string, data: Partial<Omit<BookmarkType, 'id'>>) =>
    updateBookmark(id, data)
  )

  ipcMain.handle('bookmark:delete', (_e, id: string) => deleteBookmark(id))

  ipcMain.handle('bookmark:batchDelete', (_e, ids: string[]) => batchDeleteBookmarks(ids))

  ipcMain.handle('bookmark:reorder', (_e, ids: string[]) => reorderBookmarks(ids))

  ipcMain.handle('bookmark:importOpenFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择书签文件',
      filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
      properties: ['openFile']
    })
    if (canceled || filePaths.length === 0) return null
    const { readFileSync } = await import('node:fs')
    return { html: readFileSync(filePaths[0], 'utf-8') }
  })

  ipcMain.handle('bookmark:exportSaveFile', async (e, html: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return { success: false }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出书签',
      defaultPath: 'bookmarks.html',
      filters: [{ name: 'HTML', extensions: ['html'] }]
    })
    if (canceled || !filePath) return { success: false }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(filePath, html, 'utf-8')
    return { success: true }
  })

  // ====== 数据导入 / 导出 ======

  ipcMain.handle('data:exportSaveFile', async (e, content: string, defaultFileName?: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return { success: false }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出数据',
      defaultPath: defaultFileName || 'export.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { success: false }
    writeFileSync(filePath, content, 'utf-8')
    return { success: true }
  })

  ipcMain.handle(
    'bookmark:batchCreate',
    (
      _e,
      data: {
        folders: Omit<BookmarkFolder, 'id'>[]
        bookmarks: Omit<BookmarkType, 'id'>[]
      }
    ) => {
      const createdFolders = batchCreateBookmarkFolders(data.folders)
      const createdBookmarks = batchCreateBookmarks(data.bookmarks)
      return { folders: createdFolders, bookmarks: createdBookmarks }
    }
  )

  // 书签文件夹
  ipcMain.handle('bookmarkFolder:list', () => listBookmarkFolders())

  ipcMain.handle('bookmarkFolder:create', (_e, data: Omit<BookmarkFolder, 'id'>) =>
    createBookmarkFolder(data)
  )

  ipcMain.handle('bookmarkFolder:update', (_e, id: string, data: Partial<Omit<BookmarkFolder, 'id'>>) =>
    updateBookmarkFolder(id, data)
  )

  ipcMain.handle('bookmarkFolder:delete', (_e, id: string) => deleteBookmarkFolder(id))

  ipcMain.handle('bookmarkFolder:deleteEmpty', () => deleteEmptyBookmarkFolders())

  ipcMain.handle('bookmarkFolder:reorder', (_e, ids: string[]) => reorderBookmarkFolders(ids))
}

/** 窗口控制 IPC */
function registerWindowIpc(): void {
  ipcMain.handle('window:minimize', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.minimize()
  })

  ipcMain.handle('window:maximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })

  ipcMain.handle('window:close', (e) => {
    console.info('[Window] renderer close requested', {
      timestamp: new Date().toISOString(),
      webContentsId: e.sender.id
    })
    BrowserWindow.fromWebContents(e.sender)?.close()
  })

  ipcMain.handle('window:isMaximized', (e) => {
    return BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false
  })

  ipcMain.handle('window:toggleFullscreen', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    win.setFullScreen(!win.isFullScreen())
  })

  // 打开应用自身（渲染进程 UI）的开发者工具，区别于网页标签页的开发者工具
  ipcMain.handle('window:toggleDevTools', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.webContents.toggleDevTools()
  })

  // 手动窗口缩放：Windows 上 transparent 窗口没有 WS_THICKFRAME，
  // 原生 resize 边框不可用，需主进程轮询光标位置模拟。
  // 每次拖拽都重置光标基准；主进程轮询屏幕坐标，避免光标进入
  // WebContentsView 后渲染层 pointermove 无法继续传递。
  let resizeTimer: NodeJS.Timeout | null = null
  let resizeWin: BrowserWindow | null = null

  function stopManualResize(): void {
    if (resizeTimer) {
      clearInterval(resizeTimer)
      resizeTimer = null
    }
    resizeWin = null
  }

  ipcMain.on('window:startResize', (e, direction: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || win.isMaximized() || win.isFullScreen()) return
    stopManualResize()

    let lastPos = screen.getCursorScreenPoint()
    resizeWin = win
    resizeTimer = setInterval(() => {
      if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) {
        stopManualResize()
        return
      }

      const pos = screen.getCursorScreenPoint()
      let { x, y, width, height } = win.getBounds()
      const dx = pos.x - lastPos.x
      const dy = pos.y - lastPos.y
      lastPos = pos

      if (direction.includes('e')) width += dx
      if (direction.includes('s')) height += dy
      if (direction.includes('w')) {
        width -= dx
        x += dx
      }
      if (direction.includes('n')) {
        height -= dy
        y += dy
      }
      win.setBounds({ x, y, width, height })
    }, 16)
  })

  ipcMain.on('window:endResize', () => {
    stopManualResize()
  })

  // 外部链接
  ipcMain.handle('openExternal', (_e, url: string) => shell.openExternal(url))
}

/** 应用设置 IPC */
function registerSettingsIpc(): void {
  ipcMain.handle('settings:getTabFreezeMinutes', () => getTabFreezeMinutes())
  ipcMain.handle('settings:setTabFreezeMinutes', (_e, minutes: number) => {
    setTabFreezeMinutes(minutes)
    webviewManager.setFreezeMinutes(minutes)
  })

  ipcMain.handle('settings:getRestoreLastUrl', () => getRestoreLastUrl())
  ipcMain.handle('settings:setRestoreLastUrl', (_e, enabled: boolean) => setRestoreLastUrl(enabled))

  ipcMain.handle('settings:getTabImplementation', () => getTabImplementation())
  ipcMain.handle('settings:setTabImplementation', (_e, implementation: 'browsercontent' | 'webview') => {
    setTabImplementation(implementation)
  })

  ipcMain.handle('settings:getMinimizeOnClose', () => getMinimizeOnClose())
  ipcMain.handle('settings:setMinimizeOnClose', (_e, enabled: boolean) => setMinimizeOnClose(enabled))

  ipcMain.handle('settings:getDefaultContainerId', () => getDefaultContainerId())
  ipcMain.handle('settings:setDefaultContainerId', (_e, id: string) => setDefaultContainerId(id))

  ipcMain.handle('settings:getAskContainerOnOpen', () => getAskContainerOnOpen())
  ipcMain.handle('settings:setAskContainerOnOpen', (_e, enabled: boolean) => setAskContainerOnOpen(enabled))

  ipcMain.handle('settings:getDefaultWorkspaceId', () => getDefaultWorkspaceId())
  ipcMain.handle('settings:setDefaultWorkspaceId', (_e, id: string) => setDefaultWorkspaceId(id))
  ipcMain.handle('settings:getSessionApi', () => getSessionApiSettings())
  ipcMain.handle('settings:setSessionApi', (_e, settings: { port: number; token: string }) => {
    setSessionApiSettings(settings)
  })

  // 默认浏览器
  ipcMain.handle('settings:setDefaultBrowser', (_e, enabled: boolean) => setDefaultBrowser(enabled))
  ipcMain.handle('settings:checkDefaultBrowser', () => isDefaultBrowser())
}

/** 静音网站 IPC */
function registerMutedSitesIpc(): void {
  ipcMain.handle('mutedSites:list', () => getMutedSites())
  ipcMain.handle('mutedSites:set', (_e, sites: string[]) => setMutedSites(sites))
  ipcMain.handle('mutedSites:add', (_e, hostname: string) => addMutedSite(hostname))
  ipcMain.handle('mutedSites:remove', (_e, hostname: string) => removeMutedSite(hostname))
}

/** 密码/笔记管理 IPC */
function registerPasswordIpc(): void {
  ipcMain.handle('password:list', () => listPasswords())
  ipcMain.handle('password:listBySite', (_e, siteOrigin: string) => listPasswordsBySite(siteOrigin))
  ipcMain.handle('password:create', (_e, data: Omit<PasswordEntry, 'id'>) => createPassword(data))
  ipcMain.handle('password:update', (_e, id: string, data: Partial<Omit<PasswordEntry, 'id'>>) =>
    updatePassword(id, data)
  )
  ipcMain.handle('password:delete', (_e, id: string) => deletePassword(id))
  ipcMain.handle('password:clearAll', () => clearAllPasswords())

  ipcMain.handle('password:importOpenFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入密码 CSV',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
      properties: ['openFile']
    })
    if (canceled || filePaths.length === 0) return null
    const { readFileSync } = await import('node:fs')
    return { csv: readFileSync(filePaths[0], 'utf-8') }
  })

  ipcMain.handle('password:exportSaveFile', async (e, csv: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return { success: false }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出密码',
      defaultPath: 'passwords.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (canceled || !filePath) return { success: false }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(filePath, csv, 'utf-8')
    return { success: true }
  })
}

/** 主题导入导出 IPC + nativeTheme 同步（影响 BrowserView/WebView 中网页读取的 prefers-color-scheme） */
function registerThemeIpc(): void {
  // 启动时恢复上次保存的主题来源，避免已打开网页按系统主题渲染造成闪变
  nativeTheme.themeSource = getNativeThemeSource()

  ipcMain.handle('theme:setNativeTheme', (_e, source: 'system' | 'light' | 'dark') => {
    if (source !== 'system' && source !== 'light' && source !== 'dark') {
      throw new Error(`Invalid theme source: ${source}`)
    }
    nativeTheme.themeSource = source
    setNativeThemeSource(source)
    return nativeTheme.shouldUseDarkColors
  })

  ipcMain.handle('theme:getNativeTheme', () => ({
    source: nativeTheme.themeSource,
    isDark: nativeTheme.shouldUseDarkColors
  }))

  ipcMain.handle('theme:importOpenFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入主题',
      filters: [{ name: 'ZIP 主题包', extensions: ['zip'] }],
      properties: ['openFile']
    })
    if (canceled || filePaths.length === 0) return null
    const AdmZip = (await import('adm-zip')).default
    const zip = new AdmZip(filePaths[0])
    const entry = zip.getEntry('theme.json')
    if (!entry) return null
    return { json: entry.getData().toString('utf-8') }
  })

  ipcMain.handle('theme:exportSaveFile', async (e, json: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return { success: false }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出主题',
      defaultPath: 'custom-theme.zip',
      filters: [{ name: 'ZIP 主题包', extensions: ['zip'] }]
    })
    if (canceled || !filePath) return { success: false }
    const AdmZip = (await import('adm-zip')).default
    const zip = new AdmZip()
    zip.addFile('theme.json', Buffer.from(json, 'utf-8'))
    zip.writeZip(filePath)
    return { success: true }
  })
}

/** 壁纸管理 IPC：图片存放在 userData/wallpapers/，通过 wallpaper:// 协议访问 */
function registerWallpaperIpc(): void {
  const WALLPAPER_EXTS = /\.(png|jpe?g|webp|gif|bmp|avif)$/i

  const wallpaperDir = (): string => {
    const dir = join(app.getPath('userData'), 'wallpapers')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  ipcMain.handle('wallpaper:list', () =>
    readdirSync(wallpaperDir())
      .filter(f => WALLPAPER_EXTS.test(f))
      .map(f => ({ id: f, name: basename(f, extname(f)) }))
  )

  ipcMain.handle('wallpaper:importOpenFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择壁纸图片',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] }],
      properties: ['openFile']
    })
    if (canceled || filePaths.length === 0) return null
    const src = filePaths[0]
    const ext = extname(src).toLowerCase() || '.png'
    const id = `wp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`
    copyFileSync(src, join(wallpaperDir(), id))
    return { id, name: basename(src, ext) }
  })

  ipcMain.handle('wallpaper:delete', (_e, id: string) => {
    // 只接受纯文件名，防止目录穿越
    const file = join(wallpaperDir(), basename(id))
    if (existsSync(file)) unlinkSync(file)
    return { success: true }
  })
}

/** 搜索引擎 IPC */
function registerSearchEngineIpc(): void {
  ipcMain.handle('searchEngine:list', () => listSearchEngines())
  ipcMain.handle('searchEngine:set', (_e, engines: SearchEngine[]) => setSearchEngines(engines))
  ipcMain.handle('searchEngine:getDefault', () => getDefaultSearchEngineId())
  ipcMain.handle('searchEngine:setDefault', (_e, id: string) => setDefaultSearchEngineId(id))
}

/** 技能管理 IPC */
function registerSkillIpc(): void {
  ipcMain.handle('skill:list', () => listSkills())
  ipcMain.handle('skill:search', (_e, query: string) => searchSkill(query))
  ipcMain.handle('skill:read', (_e, name: string) => readSkill(name))
  ipcMain.handle(
    'skill:write',
    (_e, name: string, description: string, content: string) => writeSkill(name, description, content),
  )
  ipcMain.handle('skill:delete', (_e, name: string) => deleteSkill(name))
}

/** 系统信息 IPC */
function registerSystemIpc(): void {
  ipcMain.handle('system:memory', () => {
    const systemMemory = process.getSystemMemoryInfo()
    const appMetrics = app.getAppMetrics()

    // 汇总所有进程的内存占用
    const totalWorkingSetSize = appMetrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0)

    return {
      // 应用总内存占用 (KB)
      appMemoryKB: totalWorkingSetSize,
      // 系统总物理内存 (KB)
      totalMemoryKB: systemMemory.total,
      // 系统可用内存 (KB)
      freeMemoryKB: systemMemory.free,
    }
  })
}

// ====== 主注册入口 ======

/**
 * 注册所有 IPC 处理器
 * 在 app ready 后调用
 */
export function registerIpcHandlers(): void {
  // ====== IPC 调用广播代理 ======
  const originalHandle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = function(channel: string, handler: (...args: any[]) => any) {
    const wrappedHandler = async (event: Electron.IpcMainInvokeEvent, ...args: any[]) => {
      const result = await handler(event, ...args)
      try {
        pluginEventBus.emit(`ipc:${channel}`, { channel, args, result })
      } catch { /* 忽略事件广播错误 */ }
      return result
    }
    return originalHandle(channel, wrappedHandler)
  } as typeof ipcMain.handle

  // ====== 数据迁移 ======
  migrateContainersToPages()
  migrateTabContainerIdToPageId()

  // ====== 各模块注册 ======
  registerSnifferIpcHandlers()
  registerWorkspaceIpc()
  registerGroupIpc()
  registerContainerIpc()
  registerPageIpc()
  registerProxyIpcHandlers()
  registerMediaHandlers()
  registerTabIpcHandlers()
  registerUpdaterIpc()
  registerExtensionHandlers()
  registerShortcutIpcHandlers()
  registerBookmarkCheckIpc()
  registerSplitIpcHandlers()
  registerBookmarkIpc()
  registerWindowIpc()
  registerSettingsIpc()
  registerMutedSitesIpc()
  registerPluginIpcHandlers()
  registerMcpIpcHandlers()
  registerChatIpcHandlers()
  registerAIProviderIpcHandlers()
  registerPasswordIpc()
  registerThemeIpc()
  registerWallpaperIpc()
  registerSearchEngineIpc()
  registerSkillIpc()
  registerSystemIpc()
  registerDebuggerIpcHandlers()
  registerSiteDataIpc()
  registerDataIpc()
  registerSyncIpc()
}
