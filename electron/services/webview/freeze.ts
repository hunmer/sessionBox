import type { BrowserWindow } from 'electron'
import type { ViewEntry, FrozenTabInfo } from './types'
import { getExtensionsForContainer } from '../extensions'
import { broadcastToRenderer, pluginEventBus } from '../plugin-event-bus'

export function disposeView(entry: ViewEntry): void {
  try {
    if (!entry.view.webContents.isDestroyed()) {
      getExtensionsForContainer(entry.containerId || null).removeTab(entry.view.webContents)
    }
  } catch {
    // 扩展可能已卸载，仍需释放底层网页。
  }
  try {
    entry.view.destroy()
  } catch {
    // 退出期间窗口或网页可能已经销毁。
  }
}

export function freezeView(
  entry: ViewEntry,
  mainWindow: BrowserWindow | null,
  snifferEnabled: boolean
): FrozenTabInfo {
  const url = entry.view.webContents.getURL()

  const frozenInfo: FrozenTabInfo = {
    url,
    lastNonAuthUrl: entry.lastNonAuthUrl,
    pageId: entry.pageId,
    containerId: entry.containerId,
    snifferEnabled
  }

  disposeView(entry)

  broadcastToRenderer('on:tab:frozen', entry.tabId, true)
  pluginEventBus.emit('tab:frozen', { tabId: entry.tabId, frozen: true })
  mainWindow?.webContents.send('on:tab:frozen', entry.tabId, true)

  return frozenInfo
}
