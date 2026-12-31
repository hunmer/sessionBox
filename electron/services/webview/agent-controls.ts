import { WebContentsView, type BrowserWindow, type Rectangle } from 'electron'
import type { AgentSpace, SpaceControl } from '../../../shared/mcp'

// 控制条独立于目标网页，网页脚本和发送给网页的 MCP 输入均无法触发按钮。
const html = `<!doctype html><html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; height: 100vh; padding: 7px; border: 1px solid #ffffff30; border-radius: 18px;
    background: #181a20f5; color: white; font: 500 13px system-ui, sans-serif;
    display: flex; align-items: center; gap: 6px; user-select: none; white-space: nowrap;
  }
  span { display: flex; align-items: center; justify-content: center; flex: 1; gap: 7px; color: #88bfff; }
  span::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor;
    box-shadow: 0 0 0 4px #ffffff0e, 0 0 8px currentColor; }
  .user span { color: #ffd083; }
  a {
    text-align: center; padding: 0 13px; line-height: 36px; border-radius: 11px;
    background: #ffffff18; color: inherit; text-decoration: none; font-weight: 600;
  }
  a:last-child { background: #ff786510; color: #ff897e; }
  a:hover, a:focus-visible { background: #ffffff29; outline-offset: -2px; }
  a:active { background: #ffffff38; }
  .user .agent-only, .agent .user-only { display: none; }
  @media (max-width: 315px) { span { display: none; } a { flex: 1; padding: 0; } }
  @media (max-width: 190px) { body { padding: 4px; gap: 2px; font-size: 11px; } }
  @media (max-height: 51px) { body { padding-block: 0; } a { line-height: min(36px, 90vh); } }
</style>
<body class="agent">
  <span class="agent-only">Agent 操作中</span><span class="user-only">由你控制</span>
  <a class="agent-only" href="https://sessionbox.invalid/takeover">接管浏览器</a>
  <a class="user-only" href="https://sessionbox.invalid/resume">交还 Agent</a>
  <a href="https://sessionbox.invalid/stop" title="结束任务，保留工作区和页面">取消控制</a>
</body></html>`

export class AgentControls {
  private view?: WebContentsView
  private control?: AgentSpace['control']
  private readonly win: BrowserWindow
  private readonly onAction: (action: SpaceControl) => void

  constructor(win: BrowserWindow, onAction: (action: SpaceControl) => void) {
    this.win = win
    this.onAction = onAction
  }

  private createView(): WebContentsView {
    const view = new WebContentsView({
      webPreferences: { sandbox: true, partition: 'agent-controls' }
    })
    view.setBackgroundColor('#00000000')
    view.setBorderRadius(18)
    const wc = view.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (this.view !== view || !view.getVisible()) return
      if (url === 'https://sessionbox.invalid/stop') this.onAction('stop')
      if (url === 'https://sessionbox.invalid/takeover' && this.control === 'agent') this.onAction('takeover')
      if (url === 'https://sessionbox.invalid/resume' && this.control === 'user') this.onAction('resume')
    })
    this.win.contentView.addChildView(view)
    void wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {
      if (!wc.isDestroyed() && this.view === view) console.warn('[AgentControls] 加载控制条失败')
    })
    return view
  }

  update(bounds: Rectangle, control: AgentSpace['control']): void {
    if (this.win.isDestroyed()) return
    const view = this.view ??= this.createView()
    const width = Math.min(328, bounds.width)
    const height = Math.min(52, bounds.height)
    const gap = Math.min(20, bounds.height - height)
    view.setBounds({
      x: Math.round(bounds.x + (bounds.width - width) / 2),
      y: bounds.y + bounds.height - height - gap,
      width, height
    })
    if (!view.getVisible()) view.setVisible(true)
    if (this.control !== control) {
      this.control = control
      void view.webContents.executeJavaScript(`document.body.className = '${control}'`).catch(() => {})
    }
  }

  // 临时菜单关闭后复用，切走标签或结束任务才释放渲染进程。
  hide(): void {
    this.view?.setVisible(false)
  }

  destroy(): void {
    const view = this.view
    if (!view) return
    this.view = undefined
    this.control = undefined
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }
}
