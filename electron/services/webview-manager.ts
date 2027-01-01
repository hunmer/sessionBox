import { deviceProfiles, quickPhone, type DeviceResize, type DeviceState } from '../../shared/device-profiles'
import { isGoogleAuthUrl } from '../../shared/google-login'
import type { CursorOptions, SpaceControl } from '../../shared/mcp'
import { BrowserWindow, WebContentsView, webContents } from 'electron'
import { openChromeContainer } from './chrome-container'
import { ensureExtensionsLoadedForContainer, getExtensionsForContainer } from './extensions'
import { getPageById, getContainerById, getGroupById, getProxyById, getZoomPreference, getTabImplementation, type Proxy, type TabImplementation } from './store'
import { applyProxyToSession } from './proxy'
import { applyUserAgent, getMobileUserAgent, getUserAgent, installClientHintsRewrite, uaDebuggers } from '../utils/user-agent'
import { broadcastToRenderer, pluginEventBus } from './plugin-event-bus'
import { handleBeforeInputEvent } from './shortcut-manager'

import type { ViewEntry, FrozenTabInfo, PendingViewInfo } from './webview/types'
import { BLOCKED_SCHEMES } from './webview/blocked-protocols'
import { registerBlockedProtocolHandlers } from './webview/blocked-protocols'
import {
  getEffectiveProxy,
  getProxyBindingText,
  resolveProxyRuntimeState,
  sendProxyInfo,
  refreshProxyInfo as doRefreshProxyInfo,
  detectProxyInfo as doDetectProxyInfo
} from './webview/proxy'
import { allowGoogleLogin, setupEventForwarding } from './webview/events'
import { disposeView, freezeView, hasPictureInPicture } from './webview/freeze'
import { startSniffing, cleanupSessionSniffer } from './webview/sniffer'
import {
  getZoomLevel as doGetZoomLevel,
  zoomIn as doZoomIn,
  zoomOut as doZoomOut,
  zoomReset as doZoomReset,
  saveZoomPreference,
  restoreZoomLevel as doRestoreZoomLevel
} from './webview/zoom'
import { BrowserContentTabView, WebviewTabView, type BaseTabView } from './webview/tab-view'
import { AgentControls } from './webview/agent-controls'

export { BLOCKED_SCHEMES }

// 为渲染层边缘缩放把手让出命中区域，避免被 WebContentsView 覆盖。
const WINDOW_RESIZE_GUTTER = 6
const FREEZE_BATCH_SIZE = 4
const FREEZE_BATCH_DELAY_MS = 200
const BUSY_RECHECK_MS = 30_000
const AGENT_VIEWPORT = { x: 0, y: 0, width: 1280, height: 800 }
const EMPTY_VIEWPORT = { x: 0, y: 0, width: 0, height: 0 }

const mobileUA = /Mobile|Android|iPhone|iPad/i

class WebviewManager {
  private sessionProxyEnabled = new Map<string, boolean>()
  private tabProxyOverride = new Map<string, string>()
  private devices = new Map<string, { ua: string; device: DeviceState | null }>()
  private views = new Map<string, ViewEntry>()
  private mainWindow: BrowserWindow | null = null
  private activeTabId: string | null = null
  private visibleTabIds = new Set<string>()
  private agentTabs = new Map<string, CursorOptions | undefined>()
  private agentControls = new Map<string, AgentControls>()
  private controlsVisible = true
  private overlayVisible = true
  private multiBoundsActive = false
  private freezeTimer: ReturnType<typeof setTimeout> | null = null
  private frozenTabUrls = new Map<string, FrozenTabInfo>()
  private pendingViews = new Map<string, PendingViewInfo>()
  private requestedWebviews = new Map<string, PendingViewInfo>()
  // 每个 tab 只允许最新一次导航在 Session 初始化完成后继续执行。
  private navigationRequests = new Map<string, number>()
  private webContentsWaiters = new Map<
    string,
    Set<{
      resolve: (webContents: Electron.WebContents) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }>
  >()
  private _freezeMinutes = 0
  private aria2Enabled = false
  private snifferEnabled = new Map<string, boolean>()
  private sessionSnifferInstalled = new Map<string, Electron.Session>()
  private tabImplementation: TabImplementation = 'webview'

  setMainWindow(win: BrowserWindow): void {
    this.mainWindow = win
    this.tabImplementation = getTabImplementation()
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow
  }

  private reserveResizeGutter(rect: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
    const win = this.mainWindow
    if (!win || win.isDestroyed()) return rect
    const content = win.getContentBounds()
    const result = { ...rect }
    if (rect.x + rect.width >= content.width) {
      result.width = Math.max(1, rect.width - WINDOW_RESIZE_GUTTER)
    }
    if (rect.y + rect.height >= content.height) {
      result.height = Math.max(1, rect.height - WINDOW_RESIZE_GUTTER)
    }
    return result
  }

  setAria2Enabled(enabled: boolean): void {
    this.aria2Enabled = enabled
  }

  // ====== 代理管理 ======

  async refreshProxyInfo(tabId: string): Promise<void> {
    const entry = this.views.get(tabId)
    if (!entry) return
    const state = resolveProxyRuntimeState(tabId, entry, this.sessionProxyEnabled, this.tabProxyOverride)
    await doRefreshProxyInfo(this.mainWindow, tabId, entry, state)
  }

  async detectProxyInfo(tabId: string): Promise<{ ok: boolean; ip?: string; error?: string }> {
    const entry = this.views.get(tabId)
    if (!entry) return { ok: false, error: '标签页不存在' }
    return doDetectProxyInfo(this.mainWindow, tabId, entry, this.sessionProxyEnabled, this.tabProxyOverride)
  }

  async setProxyEnabledForTab(tabId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean; error?: string }> {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { ok: false, enabled, error: '标签页不存在' }
    }

    const proxy = getEffectiveProxy(entry.pageId)
    if (!proxy) {
      sendProxyInfo(this.mainWindow, tabId, null)
      return { ok: false, enabled: false, error: '当前标签页未绑定代理' }
    }

    if (enabled && proxy.enabled === false) {
      return { ok: false, enabled: false, error: '代理配置已被禁用' }
    }

    const relatedTabIds = this.getTabIdsByContainer(entry.containerId)
    this.sessionProxyEnabled.set(entry.containerId, enabled)

    console.log('[WebviewManager] setProxyEnabledForTab', {
      tabId, pageId: entry.pageId, containerId: entry.containerId,
      proxyId: proxy.id, proxyName: proxy.name, enabled, relatedTabIds
    })

    try {
      await applyProxyToSession(entry.view.webContents.session, enabled ? proxy : null)
      for (const relatedTabId of relatedTabIds) {
        await this.refreshProxyInfo(relatedTabId)
      }
      for (const relatedTabId of relatedTabIds) {
        this.reload(relatedTabId)
      }
      return { ok: true, enabled }
    } catch (error) {
      this.sessionProxyEnabled.set(entry.containerId, !enabled)
      for (const relatedTabId of relatedTabIds) {
        await this.refreshProxyInfo(relatedTabId)
      }
      return {
        ok: false,
        enabled: !enabled,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async applyProxyToTab(tabId: string, proxyId: string | null): Promise<{ ok: boolean; error?: string }> {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { ok: false, error: '标签页不存在' }
    }

    const session = entry.view.webContents.session

    try {
      if (proxyId) {
        const proxy = getProxyById(proxyId)
        if (!proxy) return { ok: false, error: '代理不存在' }

        console.log('[WebviewManager] applyProxyToTab override', {
          tabId, pageId: entry.pageId, containerId: entry.containerId,
          proxyId, proxyName: proxy.name
        })
        this.tabProxyOverride.set(tabId, proxyId)
        await applyProxyToSession(session, proxy)
      } else {
        this.tabProxyOverride.delete(tabId)
        const effectiveProxy = getEffectiveProxy(entry.pageId)
        console.log('[WebviewManager] applyProxyToTab reset', {
          tabId, pageId: entry.pageId, containerId: entry.containerId,
          effectiveProxyId: effectiveProxy?.id ?? null,
          effectiveProxyName: effectiveProxy?.name ?? null,
          sessionProxyEnabled: this.sessionProxyEnabled.get(entry.containerId)
        })
        if (effectiveProxy && this.sessionProxyEnabled.get(entry.containerId)) {
          await applyProxyToSession(session, effectiveProxy)
        } else {
          await applyProxyToSession(session, null)
        }
      }

      await this.refreshProxyInfo(tabId)
      this.reload(tabId)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  // ====== 视图创建与销毁 ======

  private requestWebview(tabId: string, request: PendingViewInfo): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return

    const page = getPageById(request.pageId)
    this.requestedWebviews.set(tabId, request)
    this.mainWindow.webContents.send('on:tab-webview:create', {
      tabId,
      partition: request.containerId ? `persist:container-${request.containerId}` : '',
      userAgent: this.devices.get(tabId)?.ua ?? getUserAgent(page?.userAgent)
    })
  }

  createView(tabId: string, pageId: string, url: string, containerOverride?: string, lastNonAuthUrl?: string) {
    if (!this.mainWindow) return null
    if (url.startsWith('sessionbox://')) return null

    const page = getPageById(pageId)
    const containerId = containerOverride || page?.containerId || ''
    const partition = containerId ? `persist:container-${containerId}` : ''

    if (this.tabImplementation === 'webview') {
      this.requestWebview(tabId, { url, pageId, containerId, lastNonAuthUrl })
      return null
    }

    const nativeView = new WebContentsView({
      webPreferences: {
        // Electron 44 不显示文档画中画窗口，让网站选用原生视频画中画。
        disableBlinkFeatures: 'DocumentPictureInPictureAPI',
        partition: containerId ? partition : undefined
      }
    })
    const view = new BrowserContentTabView(tabId, nativeView, this.mainWindow)
    this.initializeView(tabId, pageId, url, containerId, view, lastNonAuthUrl)
    return view.webContents
  }

  attachWebview(tabId: string, webContentsId: number): boolean {
    if (!this.mainWindow || this.tabImplementation !== 'webview') {
      console.warn('[WebviewManager] attachWebview rejected: implementation unavailable', { tabId, webContentsId })
      return false
    }
    if (this.views.has(tabId)) return true

    const request = this.requestedWebviews.get(tabId)
    const guest = webContents.fromId(webContentsId)
    if (!request || !guest || guest.isDestroyed()) {
      console.warn('[WebviewManager] attachWebview deferred', {
        tabId,
        webContentsId,
        hasRequest: !!request,
        hasGuest: !!guest,
        guestDestroyed: guest?.isDestroyed() ?? null
      })
      return false
    }

    this.requestedWebviews.delete(tabId)
    console.log('[WebviewManager] attachWebview accepted', { tabId, webContentsId, url: request.url })
    const view = new WebviewTabView(tabId, guest, this.mainWindow)
    this.initializeView(tabId, request.pageId, request.url, request.containerId, view, request.lastNonAuthUrl)

    let recoveryUrl = request.url
    guest.on('did-navigate', (_event, url) => { recoveryUrl = url })
    guest.on('did-navigate-in-page', (_event, url) => { recoveryUrl = url })
    guest.once('destroyed', () => {
      const entry = this.views.get(tabId)
      if (!entry || entry.view.webContents !== guest) return

      this.detachView(entry)
      this.requestWebview(tabId, {
        ...request,
        url: recoveryUrl,
        lastNonAuthUrl: entry.lastNonAuthUrl
      })
    })

    if (this.activeTabId === tabId) {
      this.switchView(tabId)
    }
    return true
  }

  getRequestedWebviews(): Array<{ tabId: string; partition: string; userAgent: string }> {
    return [...this.requestedWebviews].map(([tabId, request]) => {
      const page = getPageById(request.pageId)
      return {
        tabId,
        partition: request.containerId ? `persist:container-${request.containerId}` : '',
        userAgent: this.devices.get(tabId)?.ua ?? getUserAgent(page?.userAgent)
      }
    })
  }

  private initializeView(
    tabId: string,
    pageId: string,
    url: string,
    containerId: string,
    view: BaseTabView,
    lastNonAuthUrl?: string
  ): void {
    if (!this.mainWindow) return

    const page = getPageById(pageId)
    const container = containerId ? getContainerById(containerId) : undefined

    const proxyId = page?.proxyId ?? container?.proxyId ?? (page ? getGroupById(page.groupId)?.proxyId : undefined)
    const proxy = proxyId ? getProxyById(proxyId) : undefined
    const partition = containerId ? `persist:container-${containerId}` : ''

    const ua = this.devices.get(tabId)?.ua ?? getUserAgent(page?.userAgent)
    applyUserAgent(view.webContents, ua)
    view.setDevice(this.devices.get(tabId)?.device ?? (mobileUA.test(ua) ? quickPhone : null))
    installClientHintsRewrite(view.webContents.session)
    registerBlockedProtocolHandlers(view.webContents.session)

    let applyProxyPromise: Promise<void> | null = null
    const shouldAutoApplyProxy = proxy && proxy.enabled !== false && container?.autoProxyEnabled === true

    console.log('[WebviewManager] createView proxy decision', {
      tabId, pageId, containerId, partition: partition || 'default',
      proxyId: proxy?.id ?? null, proxyName: proxy?.name ?? null,
      hasProxy: !!proxy, proxyEnabled: proxy?.enabled !== false,
      autoProxyEnabled: container?.autoProxyEnabled === true, shouldAutoApplyProxy
    })

    if (shouldAutoApplyProxy) {
      this.sessionProxyEnabled.set(containerId, true)
      applyProxyPromise = applyProxyToSession(view.webContents.session, proxy!)
        .catch((error) => {
          console.error('[WebviewManager] setProxy failed', {
            tabId, partition: partition || 'default',
            proxyMode: proxy!.proxyMode ?? 'global',
            message: error instanceof Error ? error.message : String(error)
          })
        })
    } else if (proxy) {
      this.sessionProxyEnabled.set(containerId, false)
      sendProxyInfo(this.mainWindow, tabId, {
        enabled: proxy.enabled !== false,
        applied: false,
        name: proxy.name,
        text: getProxyBindingText(proxy),
        status: 'idle',
        proxyMode: proxy.proxyMode ?? 'global'
      })
    } else {
      sendProxyInfo(this.mainWindow, tabId, null)
    }

    // 原生 WebContentsView 隐藏后再设置尺寸，Chromium 的初始视口仍可能是 0×0。
    if (this.agentTabs.has(tabId)) view.setBounds(AGENT_VIEWPORT)
    view.setVisible(false)

    const entry: ViewEntry = {
      view,
      tabId,
      pageId,
      containerId,
      lastActiveAt: Date.now(),
      lastNonAuthUrl: lastNonAuthUrl || (isGoogleAuthUrl(url) ? undefined : url)
    }
    this.views.set(tabId, entry)
    if (this.agentTabs.has(tabId)) this.applyAgentState(tabId)
    this.startFreezeTimer()
    pluginEventBus.emit('tab:created', { tabId, pageId, url })

    // 设置事件转发（will-download 在 session 级去重注册，见 events.ts）
    setupEventForwarding(
      tabId, view, this.mainWindow, this.views,
      this.snifferEnabled,
      (tid) => this.startSniffingInternal(tid),
      () => this.aria2Enabled
    )

    if (this.snifferEnabled.get(tabId)) this.startSniffingInternal(tabId)

    // 拦截快捷键
    view.webContents.on('before-input-event', (event, input) => {
      if (handleBeforeInputEvent(input, view.webContents)) {
        event.preventDefault()
      }
    })

    const extensions = getExtensionsForContainer(containerId || null)
    extensions.addTab(view.webContents, this.mainWindow)
    this.resolveWebContentsWaiters(tabId, view.webContents)

    console.info('[WebviewManager] extension session attached to tab', {
      tabId,
      webContentsId: view.webContents.id,
      containerId: containerId || null,
      sessionStoragePath: view.webContents.session.getStoragePath(),
      url
    })

    // 恢复缩放偏好
    const savedZoom = getZoomPreference(pageId)
    if (savedZoom !== undefined && savedZoom !== 0) {
      view.webContents.setZoomLevel(savedZoom)
    }

    entry.initialNavigation = (async () => {
      try {
        if (applyProxyPromise) await applyProxyPromise
        await this.refreshProxyInfo(tabId)
        await this.loadURLWhenExtensionsReady(entry, url, 'initial')
      } catch (error) {
        console.error('[WebviewManager] initial navigation setup failed', {
          tabId,
          webContentsId: view.webContents.id,
          containerId: containerId || null,
          url,
          message: error instanceof Error ? error.message : String(error)
        })
      }
    })().finally(() => { entry.initialNavigation = undefined })

  }

  registerPendingView(tabId: string, pageId: string, containerId: string, url: string, lastNonAuthUrl?: string, chrome?: boolean): void {
    if (url.startsWith('sessionbox://')) return
    const external = chrome ?? (!!containerId && getContainerById(containerId)?.type === 'chrome')
    this.pendingViews.set(tabId, { url, pageId, containerId, lastNonAuthUrl, chrome: external })
  }

  setAgentActive(tabId: string, active: boolean, onControl?: (action: SpaceControl) => void, cursor?: CursorOptions): void {
    if (active) this.agentTabs.set(tabId, cursor)
    else this.agentTabs.delete(tabId)
    // 用户接管时暂停 Agent 输入，但仍需要保留交还与取消入口。
    if (!onControl) {
      this.agentControls.get(tabId)?.destroy()
      this.agentControls.delete(tabId)
    } else if (this.mainWindow && !this.agentControls.has(tabId)) {
      this.agentControls.set(tabId, new AgentControls(this.mainWindow, onControl))
    }
    this.applyAgentState(tabId)
    this.syncAgentControls(tabId)
  }

  private syncAgentControls(tabId: string): void {
    const controls = this.agentControls.get(tabId)
    if (!controls) return
    const bounds = this.views.get(tabId)?.view.visibleBounds
    if (!this.controlsVisible) controls.hide()
    else if (!bounds || bounds.width <= 0 || bounds.height <= 0) controls.destroy()
    else controls.update(bounds, this.agentTabs.has(tabId) ? 'agent' : 'user')
  }

  private applyAgentState(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    const active = this.agentTabs.has(tabId)
    entry.view.setAgentControlled(active, this.agentTabs.get(tabId))
    entry.agentPopup = active ? url => this.navigate(tabId, url) : undefined
    if (!this.visibleTabIds.has(tabId)) entry.view.setBounds(active ? AGENT_VIEWPORT : EMPTY_VIEWPORT)
    if (!active) this.startFreezeTimer()
  }

  async agentPage(tabId: string, signal: AbortSignal, url?: string): Promise<Electron.WebContents> {
    const wc = this.ensureWebContentsForTab(tabId) ?? await this.waitForWebContents(tabId)
    const entry = this.views.get(tabId)
    await entry?.initialNavigation
    signal.throwIfAborted()
    if (!entry || wc.isDestroyed() || !this.agentTabs.has(tabId)) throw new Error('Tab unavailable')
    if (url) {
      if (!allowGoogleLogin(entry, this.mainWindow!, url)) throw new Error('Login requires user control')
      signal.throwIfAborted()
      await wc.loadURL(url)
    }
    return wc
  }

  async waitForWebContents(tabId: string, timeoutMs = 10_000): Promise<Electron.WebContents> {
    const existing = this.getWebContents(tabId)
    if (existing && !existing.isDestroyed()) return existing

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiters = this.webContentsWaiters.get(tabId)
        waiters?.delete(waiter)
        if (waiters?.size === 0) this.webContentsWaiters.delete(tabId)
        reject(new Error(`Timed out waiting for tab ${tabId} WebContents`))
      }, timeoutMs)
      const waiter = { resolve, reject, timer }
      const waiters = this.webContentsWaiters.get(tabId) ?? new Set()
      waiters.add(waiter)
      this.webContentsWaiters.set(tabId, waiters)
    })
  }

  /**
   * Extension tabs can be created inactive. Materialize their view before an
   * extension API needs the underlying WebContents.
   */
  ensureWebContentsForTab(tabId: string): Electron.WebContents | undefined {
    const existing = this.getWebContents(tabId)
    if (existing && !existing.isDestroyed()) return existing
    const entry = this.ensureViewReady(tabId)
    return entry?.view.webContents
  }

  private resolveWebContentsWaiters(tabId: string, webContents: Electron.WebContents): void {
    const waiters = this.webContentsWaiters.get(tabId)
    if (!waiters) return
    this.webContentsWaiters.delete(tabId)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(webContents)
    }
  }

  private ensureViewReady(tabId: string): ViewEntry | null {
    const existing = this.views.get(tabId)
    if (existing) return existing

    if (this.frozenTabUrls.has(tabId)) {
      const frozen = this.frozenTabUrls.get(tabId)!
      this.frozenTabUrls.delete(tabId)
      if (frozen.snifferEnabled) this.snifferEnabled.set(tabId, true)
      this.createView(tabId, frozen.pageId, frozen.url, frozen.containerId, frozen.lastNonAuthUrl)
      broadcastToRenderer('on:tab:frozen', tabId, false)
      pluginEventBus.emit('tab:unfrozen', { tabId })
      this.mainWindow?.webContents.send('on:tab:frozen', tabId, false)
      return this.views.get(tabId) ?? null
    }

    if (this.pendingViews.has(tabId)) {
      const pending = this.pendingViews.get(tabId)!
      if (pending.chrome) return null
      this.pendingViews.delete(tabId)
      this.createView(tabId, pending.pageId, pending.url, pending.containerId || undefined, pending.lastNonAuthUrl)
      return this.views.get(tabId) ?? null
    }

    return null
  }

  private cancelWebContentsWaiters(tabId: string): void {
    const waiters = this.webContentsWaiters.get(tabId)
    if (!waiters) return
    this.webContentsWaiters.delete(tabId)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`Tab ${tabId} closed before WebContents became ready`))
    }
  }

  private detachView(entry: ViewEntry): void {
    this.agentControls.get(entry.tabId)?.destroy()
    this.views.delete(entry.tabId)
    this.navigationRequests.delete(entry.tabId)
    cleanupSessionSniffer(entry.containerId, this.snifferEnabled, this.views, this.sessionSnifferInstalled)
    if (!this.views.size) this.stopFreezeTimer()
  }

  destroyView(tabId: string): void {
    this.devices.delete(tabId)
    pluginEventBus.emit('tab:closed', { tabId })
    this.agentTabs.delete(tabId)
    this.agentControls.get(tabId)?.destroy()
    this.agentControls.delete(tabId)
    this.pendingViews.delete(tabId)
    const requestedWebview = this.requestedWebviews.delete(tabId)
    if (requestedWebview && this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('on:tab-webview:destroy', { tabId })
    }
    this.tabProxyOverride.delete(tabId)
    this.visibleTabIds.delete(tabId)
    this.snifferEnabled.delete(tabId)
    this.cancelWebContentsWaiters(tabId)
    this.frozenTabUrls.delete(tabId)
    if (this.activeTabId === tabId) this.activeTabId = null

    const entry = this.views.get(tabId)
    if (!entry) {
      this.navigationRequests.delete(tabId)
      return
    }

    this.detachView(entry)
    disposeView(entry)
    sendProxyInfo(this.mainWindow, tabId, null)
  }

  // 新视图初始化时已隐藏，只需收起上一轮布局中离开的视图。
  private setVisibleTabs(next: Set<string>): void {
    for (const id of this.visibleTabIds) {
      if (next.has(id)) continue
      const entry = this.views.get(id)
      if (!entry) continue
      entry.lastActiveAt = Date.now()
      this.startFreezeTimer()
      if (this.agentTabs.has(id)) entry.view.setBounds(AGENT_VIEWPORT)
      entry.view.setVisible(false)
      this.agentControls.get(id)?.destroy()
      if (!this.agentTabs.has(id)) entry.view.setBounds(EMPTY_VIEWPORT)
    }
    this.visibleTabIds = next
    for (const id of next) this.syncAgentControls(id)
  }

  private hideAllViews(): void {
    this.setVisibleTabs(new Set())
    this.multiBoundsActive = false
  }

  // ====== 视图切换与布局 ======

  private openChromeShortcut(shortcut: PendingViewInfo, url: string): void {
    // 页面可以重新绑定，禁止回退到旧容器或用户的默认 Chrome 配置。
    const id = shortcut.pageId ? getPageById(shortcut.pageId)?.containerId : shortcut.containerId
    if (id && getContainerById(id)?.type === 'chrome') openChromeContainer(id, url)
  }

  switchView(tabId: string): void {
    if (!this.mainWindow) return
    const shortcut = this.pendingViews.get(tabId)
    if (shortcut?.chrome) {
      this.openChromeShortcut(shortcut, shortcut.url)
      return
    }

    this.activeTabId = tabId || null
    const target = this.ensureViewReady(tabId)
    if (!target) {
      this.hideAllViews()
      if (tabId && this.requestedWebviews.has(tabId)) return
      this.activeTabId = null
      return
    }

    target.lastActiveAt = Date.now()
    this.activeTabId = tabId

    const extensions = getExtensionsForContainer(target.containerId || null)
    extensions.selectTab(target.view.webContents)

    broadcastToRenderer('on:tab:activated', tabId)
    const state = resolveProxyRuntimeState(tabId, target, this.sessionProxyEnabled, this.tabProxyOverride)
    pluginEventBus.emit('tab:activated', { tabId, pageId: target.pageId, groupId: state.groupId ?? null })
    this.mainWindow.webContents.send('on:tab:activated', tabId)
    this.mainWindow.webContents.send('on:tab:request-bounds')
    void doRefreshProxyInfo(this.mainWindow, tabId, target, state)
  }

  updateBounds(rect: { x: number; y: number; width: number; height: number }): void {
    if (!this.activeTabId) return
    const entry = this.views.get(this.activeTabId)
    if (!entry) return

    this.multiBoundsActive = false

    entry.view.setBounds(this.reserveResizeGutter(rect))
    entry.view.setVisible(this.overlayVisible)
    entry.lastActiveAt = Date.now()
    this.setVisibleTabs(new Set([this.activeTabId]))
  }

  updateMultiBounds(paneBounds: Array<{ tabId: string; rect: { x: number; y: number; width: number; height: number } }>): void {
    if (!this.mainWindow) return

    this.multiBoundsActive = true
    const visibleTabIds = new Set<string>()

    for (const { tabId, rect } of paneBounds) {
      const entry = this.ensureViewReady(tabId)
      if (entry) {
        visibleTabIds.add(tabId)
        entry.view.setBounds(this.reserveResizeGutter(rect))
        entry.view.setVisible(this.overlayVisible)
        entry.lastActiveAt = Date.now()
      }
    }

    this.setVisibleTabs(visibleTabIds)
  }

  setViewVisible(tabId: string, visible: boolean): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    if (visible) this.visibleTabIds.add(tabId)
    entry.view.setVisible(visible)
    this.syncAgentControls(tabId)
  }

  setOverlayVisible(visible: boolean): void {
    this.controlsVisible = visible
    const effectiveVisible = this.tabImplementation === 'webview' ? true : visible
    this.overlayVisible = effectiveVisible
    const targetTabIds = this.multiBoundsActive
      ? this.visibleTabIds
      : this.activeTabId ? [this.activeTabId] : []

    for (const tabId of targetTabIds) {
      this.setViewVisible(tabId, effectiveVisible)
    }
  }

  destroyAll(): void {
    this.stopFreezeTimer()
    const tabIds = [...this.views.keys()]
    for (const tabId of tabIds) {
      this.destroyView(tabId)
    }
    for (const tabId of this.requestedWebviews.keys()) {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send('on:tab-webview:destroy', { tabId })
      }
    }
    for (const id of this.webContentsWaiters.keys()) this.cancelWebContentsWaiters(id)
    this.activeTabId = null
    this.pendingViews.clear()
    this.frozenTabUrls.clear()
    this.navigationRequests.clear()
    this.devices.clear()
    this.tabProxyOverride.clear()
    this.snifferEnabled.clear()
    this.requestedWebviews.clear()
    this.visibleTabIds.clear()
    this.multiBoundsActive = false
  }

  // ====== 导航 ======

  private nextNavigationRequest(tabId: string): number {
    const requestId = (this.navigationRequests.get(tabId) ?? 0) + 1
    this.navigationRequests.set(tabId, requestId)
    return requestId
  }

  private async runWhenExtensionsReady(
    entry: ViewEntry,
    trigger: 'initial' | 'navigate' | 'reload' | 'force-reload',
    operation: () => Promise<void> | void
  ): Promise<void> {
    const { tabId, containerId } = entry
    const webContents = entry.view.webContents
    if (this.views.get(tabId) !== entry || webContents.isDestroyed()) return
    const requestId = this.nextNavigationRequest(tabId)
    const details = {
      tabId,
      requestId,
      trigger,
      webContentsId: webContents.id,
      containerId: containerId || null,
      sessionStoragePath: webContents.session.getStoragePath()
    }

    try {
      console.info('[WebviewManager] waiting for extension session initialization', details)
      await ensureExtensionsLoadedForContainer(containerId || null)

      if (this.views.get(tabId) !== entry || webContents.isDestroyed() || this.navigationRequests.get(tabId) !== requestId) {
        console.info('[WebviewManager] navigation skipped after extension session initialization', details)
        return
      }

      console.info('[WebviewManager] extension session initialization ready for navigation', details)
      await operation()
    } catch (error) {
      console.error('[WebviewManager] navigation failed after extension session initialization', {
        ...details,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private async loadURLWhenExtensionsReady(
    entry: ViewEntry,
    url: string,
    trigger: 'initial' | 'navigate'
  ): Promise<void> {
    const webContents = entry.view.webContents
    await this.runWhenExtensionsReady(entry, trigger, async () => {
      if (this.mainWindow && !allowGoogleLogin(entry, this.mainWindow, url)) return
      console.info('[WebviewManager] loadURL started', {
        tabId: entry.tabId,
        trigger,
        webContentsId: webContents.id,
        containerId: entry.containerId || null,
        sessionStoragePath: webContents.session.getStoragePath(),
        url
      })
      await webContents.loadURL(url)
      console.info('[WebviewManager] loadURL completed', {
        tabId: entry.tabId,
        trigger,
        webContentsId: webContents.id,
        containerId: entry.containerId || null,
        sessionStoragePath: webContents.session.getStoragePath(),
        url: webContents.getURL()
      })
    })
  }

  private async reloadWhenExtensionsReady(
    entry: ViewEntry,
    trigger: 'reload' | 'force-reload'
  ): Promise<void> {
    const webContents = entry.view.webContents
    await this.runWhenExtensionsReady(entry, trigger, () => {
      console.info('[WebviewManager] reload started', {
        tabId: entry.tabId,
        trigger,
        webContentsId: webContents.id,
        containerId: entry.containerId || null,
        sessionStoragePath: webContents.session.getStoragePath(),
        url: webContents.getURL()
      })
      if (trigger === 'force-reload') webContents.reloadIgnoringCache()
      else webContents.reload()
    })
  }

  navigate(tabId: string, url: string): void {
    if (url.startsWith('sessionbox://')) return
    const pending = this.pendingViews.get(tabId)
    if (pending?.chrome) {
      this.openChromeShortcut(pending, url)
      return
    }
    if (pending) {
      pending.url = url
      return
    }
    const entry = this.views.get(tabId)
    if (entry) void this.loadURLWhenExtensionsReady(entry, url, 'navigate')
  }

  goBack(tabId: string): void {
    const entry = this.views.get(tabId)
    if (entry && entry.view.webContents.navigationHistory.canGoBack()) {
      entry.view.webContents.navigationHistory.goBack()
    }
  }

  goForward(tabId: string): void {
    const entry = this.views.get(tabId)
    if (entry && entry.view.webContents.navigationHistory.canGoForward()) {
      entry.view.webContents.navigationHistory.goForward()
    }
  }

  isMobileView(tabId: string): boolean {
    const entry = this.views.get(tabId) ?? this.requestedWebviews.get(tabId)
      ?? this.pendingViews.get(tabId) ?? this.frozenTabUrls.get(tabId)
    const ua = this.getWebContents(tabId)?.getUserAgent() ?? this.devices.get(tabId)?.ua
      ?? (entry && getPageById(entry.pageId)?.userAgent)
    return mobileUA.test(ua ?? '')
  }

  getDevice(tabId: string): DeviceState | null {
    const selected = this.devices.get(tabId)
    return selected ? selected.device : this.isMobileView(tabId) ? quickPhone : null
  }

  toggleMobileView(tabId: string): boolean {
    return !!this.selectDevice(tabId, 'toggle')
  }

  selectDevice(tabId: string, id: string): DeviceState | null {
    const entry = this.views.get(tabId)
    const wc = this.getWebContents(tabId)
    if (!entry || !wc) throw new Error('网页尚未就绪')
    const original = getUserAgent(getPageById(entry.pageId)?.userAgent)
    let ua = original
    let device: DeviceState | null = null
    if (id === 'toggle') {
      const mobile = !this.isMobileView(tabId)
      if (mobile !== mobileUA.test(original)) ua = mobile ? getMobileUserAgent() : getUserAgent()
      if (mobile) device = quickPhone
    } else if (id === 'reset') {
      if (mobileUA.test(original)) device = quickPhone
    } else {
      const profile = deviceProfiles.find(item => item.id === id)
      if (!profile) throw new Error('未知设备')
      const { kind, width, height } = profile
      ua = profile.ua
      device = { id, kind, width, height, resizable: this.getDevice(tabId)?.resizable ?? false }
    }
    entry.view.setDevice(device)
    applyUserAgent(wc, ua)
    if (id === 'reset' || (id === 'toggle' && ua === original)) this.devices.delete(tabId)
    else this.devices.set(tabId, { ua, device })
    this.forceReload(tabId)
    return device
  }

  resizeDevice(tabId: string, change: DeviceResize): DeviceState | null {
    const view = this.views.get(tabId)?.view
    const wc = this.getWebContents(tabId)
    if (!view || !wc) throw new Error('网页尚未就绪')
    let current = this.getDevice(tabId)
    const manual = typeof change === 'object' && change && 'custom' in change
    if (!current && (change === true || change === 'rotate' || manual) && view.paneBounds) {
      const { width, height } = view.paneBounds
      current = { id: 'custom', kind: 'desktop', width, height, resizable: change === true }
    }
    if (!current) return null
    let device: DeviceState
    if (typeof change === 'boolean') {
      device = { ...current, resizable: change }
    } else if (change === 'rotate') {
      device = { ...current, width: current.height, height: current.width }
    } else {
      if (!manual && !current.resizable) return current
      const size = manual ? change.custom : change
      if (!Number.isFinite(size?.width) || !Number.isFinite(size?.height)) return current
      const limit = (value: number) => Math.max(200, Math.min(4096, Math.round(value)))
      device = { ...current, width: limit(size.width), height: limit(size.height) }
    }
    view.setDevice(device)
    this.devices.set(tabId, { ua: wc.getUserAgent(), device })
    return device
  }

  reload(tabId: string): void {
    const entry = this.views.get(tabId)
    if (entry && !entry.view.webContents.isDestroyed()) {
      void this.reloadWhenExtensionsReady(entry, 'reload')
    }
  }

  forceReload(tabId: string): void {
    const entry = this.views.get(tabId)
    if (entry && !entry.view.webContents.isDestroyed()) {
      void this.reloadWhenExtensionsReady(entry, 'force-reload')
    }
  }

  openDevTools(tabId: string): void {
    const entry = this.views.get(tabId)
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.openDevTools()
    }
  }

  // ====== 缩放 ======

  getZoomLevel(tabId: string): number {
    return doGetZoomLevel(this.views.get(tabId))
  }

  zoomIn(tabId: string): void {
    doZoomIn(this.views.get(tabId), (tid, level) => saveZoomPreference(this.views.get(tid)))
  }

  zoomOut(tabId: string): void {
    doZoomOut(this.views.get(tabId), (tid, level) => saveZoomPreference(this.views.get(tid)))
  }

  zoomReset(tabId: string): void {
    doZoomReset(this.views.get(tabId), (tid, level) => saveZoomPreference(this.views.get(tid)))
  }

  restoreZoomLevel(tabId: string): void {
    doRestoreZoomLevel(this.views.get(tabId))
  }

  // ====== 冻结机制 ======

  setFreezeMinutes(minutes: number): void {
    this._freezeMinutes = minutes
    this.stopFreezeTimer()
    if (minutes > 0) this.startFreezeTimer(0)
  }

  private startFreezeTimer(delay = this._freezeMinutes * 60_000): void {
    if (this.freezeTimer || this._freezeMinutes <= 0 || !this.views.size || !Number.isFinite(delay)) return
    this.freezeTimer = setTimeout(() => this.checkFreeze(), Math.min(delay, 2_147_483_647))
  }

  private stopFreezeTimer(): void {
    if (this.freezeTimer) {
      clearTimeout(this.freezeTimer)
      this.freezeTimer = null
    }
  }

  private async checkFreeze(): Promise<void> {
    this.stopFreezeTimer()
    if (!this._freezeMinutes || !this.mainWindow || this.mainWindow.isDestroyed()) return

    const threshold = this._freezeMinutes * 60_000
    const now = Date.now()
    let delay = Infinity
    let released = 0
    const inUse = (id: string) => id === this.activeTabId || this.visibleTabIds.has(id) || this.agentTabs.has(id)

    for (const [tabId, entry] of this.views) {
      if (inUse(tabId)) continue
      const remaining = entry.lastActiveAt + threshold - now
      if (remaining > 0) {
        delay = Math.min(delay, remaining)
        continue
      }
      const wc = entry.view.webContents
      if (wc.isDestroyed()) continue
      if (entry.hasPlayedMedia && !wc.isCurrentlyAudible()) {
        const pipActive = await hasPictureInPicture(wc)
        // 等待渲染进程时用户可能切回、关闭标签或更改冻结设置。
        if (this._freezeMinutes * 60_000 !== threshold || !this.mainWindow || this.mainWindow.isDestroyed()) return
        if (this.views.get(tabId) !== entry || wc.isDestroyed()) continue
        if (pipActive || entry.lastActiveAt + threshold > now || inUse(tabId)) {
          delay = Math.min(delay, BUSY_RECHECK_MS)
          continue
        }
      }
      const url = wc.getURL()
      if (!url || wc.isCurrentlyAudible() || wc.isBeingCaptured() || wc.isLoading() ||
          wc.isDevToolsOpened() || (wc.debugger.isAttached() && !uaDebuggers.has(wc.debugger))) {
        delay = Math.min(delay, BUSY_RECHECK_MS)
        continue
      }
      if (url.startsWith('sessionbox://')) continue

      // 先解除绑定，避免主动销毁被 guest 的崩溃恢复逻辑重新拉起。
      this.detachView(entry)
      const sniffing = this.snifferEnabled.get(tabId) ?? false
      this.snifferEnabled.delete(tabId)
      const frozenInfo = freezeView(entry, this.mainWindow, sniffing)
      this.frozenTabUrls.set(tabId, frozenInfo)
      if (++released >= FREEZE_BATCH_SIZE) {
        delay = FREEZE_BATCH_DELAY_MS
        break
      }
    }
    this.startFreezeTimer(delay)
  }

  isFrozen(tabId: string): boolean {
    return this.frozenTabUrls.has(tabId)
  }

  // ====== 音频静音 ======

  setAudioMuted(tabId: string, muted: boolean): void {
    const entry = this.views.get(tabId)
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.setAudioMuted(muted)
    }
  }

  // ====== 嗅探 ======

  toggleSniffer(tabId: string, enabled: boolean): void {
    if (enabled) {
      this.snifferEnabled.set(tabId, true)
      this.startSniffingInternal(tabId)
    } else {
      this.snifferEnabled.delete(tabId)
      const entry = this.views.get(tabId)
      if (entry) cleanupSessionSniffer(entry.containerId, this.snifferEnabled, this.views, this.sessionSnifferInstalled)
    }
  }

  private startSniffingInternal(tabId: string): void {
    const entry = this.views.get(tabId)
    if (!entry) return
    startSniffing(entry, this.mainWindow, this.snifferEnabled, this.views, this.sessionSnifferInstalled)
  }

  isSnifferEnabled(tabId: string): boolean {
    return this.snifferEnabled.get(tabId) ?? false
  }

  // ====== 查询 ======

  getActiveTabId(): string | null {
    return this.activeTabId
  }

  getTabIdsByContainer(containerId: string): string[] {
    const result: string[] = []
    for (const [tabId, entry] of this.views) {
      if (entry.containerId === containerId) result.push(tabId)
    }
    return result
  }

  getViewInfo(tabId: string): { url: string; pageId: string; containerId: string; lastNonAuthUrl?: string } | null {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) return null
    return {
      url: entry.view.webContents.getURL(),
      pageId: entry.pageId,
      containerId: entry.containerId,
      lastNonAuthUrl: entry.lastNonAuthUrl
    }
  }

  getGoogleLogin(tabId: string) {
    return this.views.get(tabId)?.googleLogin
  }

  clearGoogleLogin(tabId: string) {
    const entry = this.views.get(tabId)
    if (entry) entry.googleLogin = undefined
  }

  getGoogleLoginWindow(tabId: string): BrowserWindow | undefined {
    const child = this.views.get(tabId)?.googleLoginWindow
    return child && !child.isDestroyed() ? child : undefined
  }

  // MCP 接管后按主动调试处理，避免在调试中冻结标签。
  claimUserAgentDebugger(wc: Electron.WebContents): boolean {
    return uaDebuggers.delete(wc.debugger)
  }

  getWebContents(tabId: string) {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) return null
    return entry.view.webContents
  }

  getWebContentsByPageId(pageId: string) {
    for (const entry of this.views.values()) {
      if (entry.pageId === pageId && !entry.view.webContents.isDestroyed()) return entry.view.webContents
    }
    return null
  }

  listOpenPageViews(): Array<{ tabId: string; pageId: string; url: string; title: string }> {
    const result: Array<{ tabId: string; pageId: string; url: string; title: string }> = []
    for (const [tabId, entry] of this.views) {
      if (!entry.pageId || entry.view.webContents.isDestroyed()) continue
      result.push({ tabId, pageId: entry.pageId, url: entry.view.webContents.getURL(), title: entry.view.webContents.getTitle() })
    }
    return result
  }

  async capturePreview(tabId: string): Promise<Electron.NativeImage | null> {
    const view = this.views.get(tabId)?.view
    if (!view || view.webContents.isDestroyed()) return null
    return view.capturePreview()
  }

  async captureTab(tabId: string, preview = false): Promise<string | null> {
    const entry = this.views.get(tabId)
    if (!entry || entry.view.webContents.isDestroyed()) return null

    try {
      const image = preview ? await this.capturePreview(tabId) : await entry.view.webContents.capturePage()
      if (!image || image.isEmpty()) return null
      if (preview) {
        const { width, height } = image.getSize()
        const scale = Math.min(1, 640 / width, 480 / height)
        const thumbnail = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image
        return 'data:image/jpeg;base64,' + thumbnail.toJPEG(72).toString('base64')
      }
      // 概览对话框预览卡片已放大（80vw 网格 2~4 列），640 宽避免放大模糊
      const resized = image.resize({ width: 640 })
      return resized.toDataURL()
    } catch {
      return null
    }
  }

  async captureTabs(tabIds: string[], workspacePreview = false): Promise<Map<string, string | null>> {
    const results = new Map<string, string | null>()
    const unique = [...new Set(tabIds)]
    const batchSize = 4
    for (let i = 0; i < unique.length; i += batchSize) {
      const batch = unique.slice(i, i + batchSize)
      await Promise.all(batch.map(async (id) => {
        const pending = this.pendingViews.get(id)
        if (workspacePreview && pending && !pending.chrome && !this.frozenTabUrls.has(id) && /^https?:\/\//i.test(pending.url)) {
          // 重启后首次打开概览只预加载卡片所需的网页，等下一轮再取帧。
          this.ensureWebContentsForTab(id)
          results.set(id, null)
          return
        }
        results.set(id, await this.captureTab(id, true))
      }))
    }
    return results
  }

  getTabIdByWebContents(target: Electron.WebContents): string | null {
    for (const [tabId, entry] of this.views) {
      if (entry.view.webContents === target) return tabId
    }
    return null
  }

  switchByWebContents(target: Electron.WebContents): string | null {
    const tabId = this.getTabIdByWebContents(target)
    if (!tabId) return null
    this.switchView(tabId)
    return tabId
  }

  destroyByWebContents(target: Electron.WebContents): string | null {
    const tabId = this.getTabIdByWebContents(target)
    if (!tabId) return null
    this.destroyView(tabId)
    return tabId
  }

  getActiveTabIdByContainer(containerId: string | null): string | null {
    for (const [tabId, entry] of this.views) {
      if (entry.containerId === (containerId ?? '')) return tabId
    }
    return null
  }
}

export const webviewManager = new WebviewManager()
