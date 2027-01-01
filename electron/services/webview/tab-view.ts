import { quickPhone, type DeviceState } from '../../../shared/device-profiles'
import type { BrowserWindow, NativeImage, WebContents, WebContentsView } from 'electron'
import type { CursorOptions } from '../../../shared/mcp'
import { setAgentGlow } from './agent-glow'
import { setAgentPointer } from './agent-cursor'

export interface TabViewBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 两种标签页宿主共用的最小生命周期契约。 */
export abstract class BaseTabView {
  private visible?: boolean
  private agentControlled = false
  private cursor?: CursorOptions
  private bounds?: TabViewBounds
  private pane?: TabViewBounds
  private device: DeviceState | null = null
  private deviceScale = 0
  private endPreview?: () => void
  private preview?: Promise<NativeImage | null>

  constructor(
    public readonly tabId: string,
    public readonly webContents: WebContents,
    protected readonly mainWindow: BrowserWindow
  ) {}

  isVisible(): boolean {
    return this.visible === true
  }

  get visibleBounds(): TabViewBounds | undefined {
    return this.visible ? this.bounds : undefined
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.restoreLayout()
    this.applyVisible(visible)
    this.visible = visible
    if (this.device) this.syncDeviceFrame()
    if (this.agentControlled) this.setAgentIndicators(visible)
  }

  setAgentControlled(active: boolean, cursor?: CursorOptions): void {
    if (active === this.agentControlled) return
    this.agentControlled = active
    this.cursor = cursor
    if (this.visible) this.setAgentIndicators(active)
  }

  restoreAgentGlow(): void {
    if (this.visible && this.agentControlled) this.setAgentIndicators(true)
  }

  private setAgentIndicators(active: boolean): void {
    void setAgentGlow(this.webContents, active)
    void setAgentPointer(this.webContents, active, this.cursor)
  }

  get paneBounds() { return this.pane }

  setMobileMode(mobile: boolean): void {
    this.setDevice(mobile ? quickPhone : null)
  }

  setDevice(device: DeviceState | null): void {
    if (this.device === device) return
    this.device = device
    if (this.pane) this.layout(this.pane, true)
    if (!device) this.syncDeviceFrame()
  }

  private syncDeviceFrame(): void {
    if (this.mainWindow.isDestroyed()) return
    this.mainWindow.webContents.send('on:tab:phone-frame', {
      tabId: this.tabId, device: this.device, scale: this.deviceScale,
      bounds: this.device && this.deviceScale ? this.visibleBounds ?? null : null
    })
  }

  setBounds(pane: TabViewBounds): void {
    this.pane = pane
    this.layout(pane, false)
  }

  private layout(pane: TabViewBounds, changed: boolean): void {
    const device = this.device
    let bounds = pane
    const scale = device && pane.width > 0 && pane.height > 0
      ? Math.min(1, (pane.width - 32) / device.width, (pane.height - 48) / device.height)
      : 0
    const fit = Math.max(0, scale)
    if (device && fit) {
      const width = Math.round(device.width * fit)
      const height = Math.round(device.height * fit)
      bounds = {
        x: pane.x + Math.round((pane.width - width) / 2),
        y: pane.y + Math.round((pane.height - height) / 2),
        width, height
      }
    }
    const prev = this.bounds
    if (!changed && prev && fit === this.deviceScale && prev.x === bounds.x && prev.y === bounds.y
      && prev.width === bounds.width && prev.height === bounds.height) return
    this.restoreLayout()
    this.applyBounds(bounds)
    if (changed || fit !== this.deviceScale) {
      if (device && fit) {
        const size = { width: device.width, height: device.height }
        this.webContents.enableDeviceEmulation({
          screenPosition: device.kind === 'desktop' ? 'desktop' : 'mobile',
          screenSize: size, viewSize: size, viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 0, scale: fit
        })
      } else if (this.deviceScale) {
        this.webContents.disableDeviceEmulation()
      }
      this.setScreenRadius(device?.kind === 'desktop' ? 0 : Math.round(18 * fit))
      this.deviceScale = fit
    }
    this.bounds = { ...bounds }
    if (device && this.visible) this.syncDeviceFrame()
  }

  capturePreview(): Promise<NativeImage | null> {
    // MCP 截图和工作区卡片可共用同一帧，不缓存已完成的结果。
    return this.preview ??= this.captureFrame().finally(() => { this.preview = undefined })
  }

  // 不改变当前标签、焦点或冻结计时。切换标签时，真实布局始终优先。
  private async captureFrame(): Promise<NativeImage | null> {
    let restore: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (!this.visible) {
        const bounds = this.bounds?.width && this.bounds.height
          ? this.bounds : { x: 0, y: 0, width: 960, height: 600 }
        restore = this.endPreview = this.preparePreview(bounds)
        // 等宿主应用布局并提交第一帧，避免截到旧画面。
        await new Promise(resolve => setTimeout(resolve, 80))
        if (this.webContents.isDestroyed() || restore !== this.endPreview) return null
      }
      return await Promise.race([
        this.webContents.capturePage(undefined, { stayHidden: true }),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 800) })
      ])
    } finally {
      clearTimeout(timer)
      if (restore && restore === this.endPreview) this.restoreLayout()
    }
  }

  private restoreLayout(): void {
    const end = this.endPreview
    if (!end) return
    this.endPreview = undefined
    if (this.webContents.isDestroyed()) return
    end()
    this.applyBounds(this.bounds ?? { x: 0, y: 0, width: 0, height: 0 })
  }

  protected setScreenRadius(_radius: number): void {}

  protected abstract preparePreview(bounds: TabViewBounds): () => void
  protected abstract applyVisible(visible: boolean): void
  protected abstract applyBounds(bounds: TabViewBounds): void
  abstract destroy(): void
}

export class BrowserContentTabView extends BaseTabView {
  constructor(
    tabId: string,
    private readonly view: WebContentsView,
    mainWindow: BrowserWindow
  ) {
    super(tabId, view.webContents, mainWindow)
    mainWindow.contentView.addChildView(view)
  }

  protected preparePreview({ width, height }: TabViewBounds): () => void {
    // 完全移出窗口会被 Chromium 剔除。保留 1px 相交区域，并用圆角裁掉它。
    this.view.setBounds({ x: 1 - width, y: 1 - height, width, height })
    this.view.setBorderRadius(12)
    this.view.setVisible(true)
    return () => {
      this.view.setVisible(false)
      this.view.setBorderRadius(0)
    }
  }

  protected setScreenRadius(radius: number): void {
    this.view.setBorderRadius(radius)
  }

  protected applyVisible(visible: boolean): void {
    this.view.setVisible(visible)
  }

  protected applyBounds(bounds: TabViewBounds): void {
    this.view.setBounds(bounds)
  }

  destroy(): void {
    this.setVisible(false)
    if (!this.mainWindow.isDestroyed()) {
      this.view.setVisible(false)
      this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
      this.mainWindow.contentView.removeChildView(this.view)
    }
    if (!this.webContents.isDestroyed()) this.webContents.close()
  }
}

export class WebviewTabView extends BaseTabView {
  constructor(
    tabId: string,
    webContents: WebContents,
    mainWindow: BrowserWindow
  ) {
    super(tabId, webContents, mainWindow)
  }

  protected preparePreview(bounds: TabViewBounds): () => void {
    this.applyBounds({ ...bounds, x: 0, y: 0 })
    this.send('on:tab-webview:set-visible', { tabId: this.tabId, visible: false, preview: true })
    return () => this.applyVisible(false)
  }

  protected applyVisible(visible: boolean): void {
    this.send('on:tab-webview:set-visible', { tabId: this.tabId, visible })
  }

  protected applyBounds(bounds: TabViewBounds): void {
    this.send('on:tab-webview:set-bounds', { tabId: this.tabId, bounds })
  }

  destroy(): void {
    this.setVisible(false)
    this.send('on:tab-webview:destroy', { tabId: this.tabId })
  }

  private send(channel: string, payload: unknown): void {
    if (!this.mainWindow.isDestroyed()) this.mainWindow.webContents.send(channel, payload)
  }
}
