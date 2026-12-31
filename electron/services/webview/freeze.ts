import type { BrowserWindow, WebContents } from 'electron'
import type { ViewEntry, FrozenTabInfo } from './types'
import { getExtensionsForContainer } from '../extensions'
import { broadcastToRenderer, pluginEventBus } from '../plugin-event-bus'

// 静音画中画既不发声也不算屏幕捕获。只在媒体页到期时查询，包含跨域播放器。
export async function hasPictureInPicture(wc: WebContents): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const probes = wc.mainFrame.framesInSubtree.map(async frame => {
      try {
        return await frame.executeJavaScript('!!document.pictureInPictureElement')
      } catch {
        return false // 子框架可能已导航或移除。
      }
    })
    return await Promise.race([
      Promise.all(probes).then(results => results.some(Boolean)),
      // 渲染进程无响应时留到下轮复查，不阻塞其他标签。
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), 500) })
    ])
  } catch {
    // 主框架在检查期间被替换，暂缓冻结。
    return true
  } finally {
    clearTimeout(timer)
  }
}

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
