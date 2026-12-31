import * as store from '../store'
import * as bookmarkStore from '../bookmark-store'
import { webviewManager } from '../webview-manager'
import type { ToolContext, McpStatus } from './types'
import { agentSpaces } from './spaces'
import type { McpListener } from './transport'

const DEFAULT_PORT = 9527

class McpServerService {
  private listener?: McpListener
  private starting?: Promise<void>
  private toolCount = 2

  async start(): Promise<void> {
    if (this.listener) return
    this.starting ??= this.listen().finally(() => { this.starting = undefined })
    return this.starting
  }

  private async listen(): Promise<void> {
    // 默认关闭时，查询状态无需初始化 SDK 和工具的校验规则。
    const [{ listenMcp }, { registerAllTools, registerBrowserTools }] = await Promise.all([
      import('./transport'),
      import('./tools')
    ])
    this.listener = await listenMcp(DEFAULT_PORT, (server, sessionId, legacy) => {
      const ctx: ToolContext = {
        sessionId,
        store,
        bookmarkStore,
        webviewManager,
        mainWindow: webviewManager.getMainWindow()
      }
      if (legacy) registerAllTools(server, ctx)
      else this.toolCount = registerBrowserTools(server, ctx)
    }, sessionId => agentSpaces.disconnect(sessionId))
    console.log(`[MCP] Server started at 127.0.0.1:${this.listener.port}`)
  }

  async stop(): Promise<void> {
    if (this.starting) await this.starting
    if (!this.listener) return
    await this.listener.close()
    this.listener = undefined
    console.log('[MCP] Server stopped')
  }

  getStatus(): McpStatus {
    return {
      enabled: store.getMcpEnabled(),
      running: this.isRunning(),
      toolCount: this.listener ? this.toolCount : 0,
      port: this.getPort()
    }
  }

  isRunning(): boolean {
    return !!this.listener
  }

  getPort(): number {
    return DEFAULT_PORT
  }
}

export const mcpServerService = new McpServerService()
