import type { MediaCommand } from '../../shared/media'
import type { DeviceResize, DeviceState } from '../../shared/device-profiles'
import { ipcRenderer } from 'electron'
import type { PageShareAction, ScreenshotPreviewAction } from '../../shared/models'
import type { ExternalAuthBrowser, ExternalAuthResult, Tab } from './types'

export function createTabApi() {
  return {
    list: (): Promise<Tab[]> => ipcRenderer.invoke('tab:list'),
    create: (pageId: string | null, url?: string, containerId?: string, workspaceId?: string, lastNonAuthUrl?: string): Promise<Tab> =>
      ipcRenderer.invoke('tab:create', pageId, url, containerId, workspaceId, lastNonAuthUrl),
    close: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:close', tabId),
    switch: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:switch', tabId),
    update: (tabId: string, data: Partial<Omit<Tab, 'id'>>): Promise<void> =>
      ipcRenderer.invoke('tab:update', tabId, data),
    reorder: (tabIds: string[]): Promise<void> => ipcRenderer.invoke('tab:reorder', tabIds),
    navigate: (tabId: string, url: string): Promise<void> =>
      ipcRenderer.invoke('tab:navigate', tabId, url),
    goBack: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:goBack', tabId),
    goForward: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:goForward', tabId),
    getDevice: (tabId: string): Promise<DeviceState | null> => ipcRenderer.invoke('tab:getDevice', tabId),
    selectDevice: (tabId: string, id: string): Promise<DeviceState | null> => ipcRenderer.invoke('tab:selectDevice', tabId, id),
    resizeDevice: (tabId: string, change: DeviceResize): Promise<DeviceState | null> =>
      ipcRenderer.invoke('tab:resizeDevice', tabId, change),
    reload: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:reload', tabId),
    forceReload: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:forceReload', tabId),
    zoomIn: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:zoomIn', tabId),
    zoomOut: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:zoomOut', tabId),
    watchMedia: (tabId: string | null): Promise<void> => ipcRenderer.invoke('tab:watchMedia', tabId),
    controlMedia: (tabId: string, action: MediaCommand, value?: number): Promise<boolean> =>
      ipcRenderer.invoke('tab:controlMedia', tabId, action, value),
    findInPage: (tabId: string, text: string, direction?: 'next' | 'previous'): Promise<number | null> =>
      ipcRenderer.invoke('tab:findInPage', tabId, text, direction),
    zoomReset: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:zoomReset', tabId),
    getZoomLevel: (tabId: string): Promise<number> => ipcRenderer.invoke('tab:getZoomLevel', tabId),
    detectProxy: (tabId: string): Promise<{ ok: boolean; ip?: string; error?: string }> =>
      ipcRenderer.invoke('tab:detect-proxy', tabId),
    setProxyEnabled: (tabId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean; error?: string }> =>
      ipcRenderer.invoke('tab:set-proxy-enabled', tabId, enabled),
    applyProxy: (tabId: string, proxyId: string | null): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('tab:apply-proxy', tabId, proxyId),
    openDevTools: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:openDevTools', tabId),
    setMuted: (tabId: string, muted: boolean): Promise<void> =>
      ipcRenderer.invoke('tab:set-muted', tabId, muted),
    openInNewWindow: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:open-in-new-window', tabId),
    openAtTaskbar: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:open-at-taskbar', tabId),
    openInBrowser: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:open-in-browser', tabId),
    dismissGoogleLogin: (tabId: string): Promise<void> => ipcRenderer.invoke('tab:dismiss-google-login', tabId),
    chooseGoogleLogin: (tabId: string): Promise<'chrome' | 'continue' | 'cancel' | null> =>
      ipcRenderer.invoke('tab:choose-google-login', tabId),
    syncExternalAuth: (
      tabId: string,
      browser: ExternalAuthBrowser,
      phase: 'start' | 'complete',
      operationId?: string
    ): Promise<ExternalAuthResult> => ipcRenderer.invoke('tab:sync-external-auth', tabId, browser, phase, operationId),
    attachWebview: (tabId: string, webContentsId: number): Promise<boolean> =>
      ipcRenderer.invoke('tab:attach-webview', tabId, webContentsId),
    listRequestedWebviews: (): Promise<Array<{ tabId: string; partition: string; userAgent: string }>> =>
      ipcRenderer.invoke('tab:list-requested-webviews'),
    capture: (tabIds: string[], workspacePreview = false): Promise<Record<string, string | null>> =>
      ipcRenderer.invoke('tab:capture', tabIds, workspacePreview),
    share: (tabId: string, action: PageShareAction): Promise<string | { copied: 'selector' | 'html' } | undefined> =>
      ipcRenderer.invoke('tab:share', tabId, action),
    cancelElementPicker: (tabId: string): Promise<void> =>
      ipcRenderer.invoke('tab:cancel-element-picker', tabId),
    screenshotPreview: (action: ScreenshotPreviewAction): Promise<boolean> =>
      ipcRenderer.invoke('tab:screenshot-preview', action),
    updateBounds: (rect: { x: number; y: number; width: number; height: number }): void =>
      ipcRenderer.send('tab:update-bounds', rect),
    setOverlayVisible: (visible: boolean): void =>
      ipcRenderer.send('tab:set-overlay-visible', visible),
    restoreAll: (): Promise<string[]> => ipcRenderer.invoke('tab:restore-all'),
    saveAll: (tabs: Tab[]): Promise<void> => ipcRenderer.invoke('tab:save-all', tabs)
  }
}
