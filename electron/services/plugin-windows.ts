import { BrowserWindow, Menu, WebContentsView, type WebContents } from 'electron'
import { join } from 'node:path'
import { followPluginLog } from './plugin-log'
import type { PluginAccountState } from '../../shared/plugin-http'
import type { PluginInfo } from './plugin-types'

const menus = new Map<WebContents, () => void>()
const viewers = new Map<WebContents, () => void>()

const accountWindows = new Map<WebContents, string>()
const loadAccount = new Map<WebContents, (account: PluginAccountState | null) => void>()

export function syncPluginAccount(sender: WebContents, pluginId: string, account: PluginAccountState | null) {
  if (!accountWindows.has(sender)) sender.once('destroyed', () => accountWindows.delete(sender))
  accountWindows.set(sender, pluginId)
  for (const [target, id] of accountWindows) {
    if (id !== pluginId || target.isDestroyed()) continue
    loadAccount.get(target)?.(account)
    if (target !== sender) target.send('on:plugin-account', pluginId, account)
  }
}

export function showPluginMenu(sender: WebContents) {
  menus.get(sender)?.()
}

export function followWindowLog(sender: WebContents) {
  const start = viewers.get(sender)
  if (!start) throw new Error('仅限插件日志窗口')
  start()
}

function createWindow(title: string, width: number, height: number) {
  const win = new BrowserWindow({
    title, width, height, minWidth: 680, minHeight: 440, show: false, autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false }
  })
  win.once('ready-to-show', () => win.show())
  return win
}

async function loadView(win: BrowserWindow, view: string, info: PluginInfo) {
  const query = { view, pluginId: info.id, name: info.name, version: info.version }
  try {
    if (process.env.ELECTRON_RENDERER_URL) {
      const url = new URL(process.env.ELECTRON_RENDERER_URL)
      url.search = new URLSearchParams(query).toString()
      await win.loadURL(url.href)
    } else {
      await win.loadFile(join(__dirname, '../renderer/index.html'), { query })
    }
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}

export async function openPluginShell(info: PluginInfo, url: string, debug: () => void, logs: () => void) {
  const win = createWindow(info.name, 1280, 860)
  const sender = win.webContents
  // 插件页面只占工具栏下方区域，不继承宿主的 preload 或 IPC 权限。
  const content = new WebContentsView({ webPreferences: {
    sandbox: true, contextIsolation: true, preload: join(__dirname, '../preload/plugin-account-preload.js')
  } })
  win.contentView.addChildView(content)
  const layout = () => {
    const [width, height] = win.getContentSize()
    const top = Math.round(52 * sender.getZoomFactor())
    content.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) })
  }
  win.on('resize', layout)
  let selected = ''
  let loadedUrl = ''
  let delivered = ''
  let loading = false
  let unavailable = false
  const notify = () => {
    if (loading || unavailable || selected === delivered || sender.isDestroyed()) return
    if (content.webContents.getURL().split('#')[0] !== loadedUrl.split('#')[0]) return
    content.webContents.send('plugin:account-change', selected)
    delivered = selected
  }
  const load = async () => {
    if (unavailable || loading) return
    const target = new URL(url)
    if (selected) target.searchParams.set('sessionPage', selected)
    loadedUrl = target.href
    delivered = selected
    loading = true
    try {
      await content.webContents.loadURL(loadedUrl)
    } catch {
      loadedUrl = ''
    } finally {
      loading = false
    }
    if (sender.isDestroyed()) return
    sender.send('on:plugin-load-status', !!loadedUrl)
    if (loadedUrl) notify()
  }
  loadAccount.set(sender, account => {
    unavailable = !!account?.error
    content.setVisible(!unavailable)
    if (unavailable) return
    selected = account?.value || ''
    if (!loadedUrl) void load()
    else notify()
  })
  const menu = Menu.buildFromTemplate([
    { label: '打开 HTTP 调试', click: debug },
    { label: '查看日志', click: logs },
    { type: 'separator' },
    { label: '刷新插件页面', click: load }
  ])
  menus.set(sender, () => menu.popup({ window: win }))
  win.once('closed', () => {
    menus.delete(sender)
    loadAccount.delete(sender)
    if (!content.webContents.isDestroyed()) content.webContents.close()
  })
  await loadView(win, 'plugin-shell', info)
  if (win.isDestroyed()) return
  layout()
}

export function openLogWindow(info: PluginInfo, userDataPath: string) {
  const win = createWindow(info.name + ' · 插件日志', 980, 680)
  const sender = win.webContents
  let stop: (() => void) | undefined
  viewers.set(sender, () => {
    stop?.()
    stop = followPluginLog(userDataPath, info.id, text => {
      if (!sender.isDestroyed()) sender.send('on:plugin-log', text)
    })
  })
  win.once('closed', () => {
    stop?.()
    viewers.delete(sender)
  })
  return loadView(win, 'plugin-log', info)
}
