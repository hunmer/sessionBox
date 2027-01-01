import { app, ipcMain, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { MediaCommand, PageMedia } from '../../shared/media'
import { webviewManager } from '../services/webview-manager'
import { controlMedia, detectMedia, mediaArtwork, type MediaTarget } from '../services/webview/media'

type SystemCommand = 'play' | 'pause' | 'toggle'
type SystemControls = {
  (): void
  (handle: Buffer, callback: (action: SystemCommand) => void, title: string, artist: string, paused: boolean, artwork: Buffer): void
}

export function registerMediaHandlers() {
  let active: string | null = null
  let target: MediaTarget | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let controls: SystemControls | undefined
  let supported = process.platform === 'darwin' || process.platform === 'win32'
  let published: PageMedia | null = null

  function syncSystem(win: BrowserWindow | null, state: PageMedia | null) {
    if (!supported) return
    try {
      if (!state || !win || win.isDestroyed()) {
        if (published) controls?.()
        published = null
        return
      }
      if (published && published.title === state.title && published.artist === state.artist
        && published.paused === state.paused && published.artwork === state.artwork) return
      controls ??= require(join(__dirname, 'media.node')) as SystemControls
      controls(win.getNativeWindowHandle(), action => {
        if (!active || !target) return
        const cmd = action === 'toggle' ? (target.state.paused ? 'play' : 'pause') : action
        void execute(active, cmd)
      }, state.title, state.artist, state.paused, Buffer.from(state.artwork.split(',')[1] || '', 'base64'))
      published = { ...state }
    } catch (error) {
      supported = false
      console.warn('[Media] 系统媒体控制不可用', error)
    }
  }

  function notify() {
    const win = webviewManager.getMainWindow()
    const state = target?.state ?? null
    syncSystem(win, state)
    if (win && !win.isDestroyed()) win.webContents.send('on:tab:media', active, state)
  }

  async function refresh() {
    clearTimeout(timer)
    const current = ++revision
    const wc = active && webviewManager.getWebContents(active)
    let next: MediaTarget | null = null
    if (wc) {
      try {
        next = await detectMedia(wc)
      } catch { /* 页面已导航或销毁 */ }
    }
    if (current !== revision) return
    const same = next && target && next.frame === target.frame && next.index === target.index
      && next.artKey === target.artKey && next.state.title === target.state.title
    if (next && same && target) next.state.artwork = target.state.artwork
    target = next
    notify()
    if (!next) return
    if (!same) {
      const art = await mediaArtwork(next)
      if (current !== revision) return
      if (art) {
        next.state.artwork = art
        notify()
      }
    }
    timer = setTimeout(refresh, next.state.paused ? 2000 : 1000)
  }

  function watch(tabId: string | null) {
    if (active !== tabId) {
      active = tabId
      target = null
      notify()
    }
    void refresh()
  }

  async function execute(tabId: string, action: MediaCommand, value?: number) {
    const wc = webviewManager.getWebContents(tabId)
    if (!target || tabId !== active || !wc || target.frame.isDestroyed() || target.frame.detached || target.frame.top !== wc.mainFrame) return false
    const ok = await controlMedia(target, action, value)
    if (tabId === active) void refresh()
    return ok
  }

  ipcMain.handle('tab:watchMedia', (event, tabId: string | null) => {
    if (event.sender === webviewManager.getMainWindow()?.webContents) watch(tabId)
  })
  ipcMain.handle('tab:controlMedia', (event, tabId: string, action: MediaCommand, value?: number) =>
    event.sender === webviewManager.getMainWindow()?.webContents && execute(tabId, action, value))
  app.on('before-quit', () => watch(null))
}
