import { screen } from 'electron'
import { runAction } from '../page-actions'
import { agentSpaces } from '../spaces'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ToolContext } from '../types'

/** 确保 debugger 已 attach 到目标 tab 的 WebContents */
function ensureDebuggerAttached(ctx: ToolContext, tabId: string): any {
  const wc = ctx.webviewManager.getWebContents(tabId)
  if (!wc) throw new Error(`No WebContents for tab ${tabId}`)

  const attached = wc.debugger.isAttached()
  if (!attached || ctx.webviewManager.claimUserAgentDebugger(wc)) {
    if (!attached) wc.debugger.attach('1.3')

    // 启用常用域
    try { wc.debugger.sendCommand('Runtime.enable') } catch {}
    try { wc.debugger.sendCommand('Page.enable') } catch {}
    try { wc.debugger.sendCommand('Network.enable') } catch {}
  }

  return wc
}

/** 成功响应 */
function ok(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...data }) }]
  }
}

/** 错误响应 */
function err(message: string) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message }) }]
  }
}

export function registerCdpTools(server: McpServer, ctx: ToolContext): number {
  // 1. execute_js
  server.tool(
    'execute_js',
    'Execute JavaScript in a tab under this connection’s control. Call browser_space attach(tabId) first.',
    {
      tabId: z.string().describe('Tab ID to execute JavaScript in'),
      code: z.string().describe('JavaScript code to execute')
    },
    async ({ tabId, code }) => {
      try {
        const result = await agentSpaces.runControlled(ctx, tabId, async () => {
          const wc = ctx.webviewManager.getWebContents(tabId)
          if (!wc) throw new Error(`No WebContents for tab ${tabId}`)
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            return await Promise.race([
              wc.executeJavaScript(code),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Execution timed out after 10s')), 10_000)
              })
            ])
          } finally {
            clearTimeout(timer)
          }
        })

        return ok({ tabId, result: result ?? null })
      } catch (error: any) {
        return err(error?.message ?? String(error))
      }
    }
  )

  // 2. cdp_command
  server.tool(
    'cdp_command',
    'Send a tab-scoped CDP command after browser_space attach(tabId) on this connection.',
    {
      tabId: z.string().describe('Tab ID to send CDP command to'),
      method: z.string().describe('CDP method name (e.g. "Runtime.evaluate", "Page.captureScreenshot")'),
      // Zod 4's JSON Schema conversion crashes on single-argument z.record(valueSchema)
      params: z.record(z.string(), z.any()).optional().describe('CDP command parameters')
    },
    async ({ tabId, method, params }) => {
      try {
        const result = await agentSpaces.runControlled(ctx, tabId, async (check, cursor) => {
          if (/^(Target\.|Browser\.|Page\.addScriptToEvaluateOn|Runtime\.addBinding|Page\.setBypassCSP)/.test(method)) {
            throw new Error('Only current-tab, non-persistent CDP commands are allowed')
          }
          const wc = ensureDebuggerAttached(ctx, tabId)
          if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') {
            // 复用点击前的轨迹和目标校验，按键、修饰键与释放时机仍由 CDP 调用方决定。
            const scale = screen.getDisplayMatching(ctx.mainWindow!.getBounds()).scaleFactor
            await runAction(wc, { op: 'click', x: params.x, y: params.y }, check, scale, cursor, 'prepare')
            check()
          }
          return wc.debugger.sendCommand(method, params ?? {})
        })
        return ok({ tabId, method, result })
      } catch (error: any) {
        return err(error?.message ?? String(error))
      }
    }
  )

  // 3. screenshot
  server.tool(
    'screenshot',
    'Capture a screenshot of a tab and return the base64 image data',
    {
      tabId: z.string().describe('Tab ID to screenshot')
    },
    async ({ tabId }) => {
      try {
        agentSpaces.assertLegacyAllowed(tabId)
        const dataUrl = await ctx.webviewManager.captureTab(tabId)
        if (!dataUrl) return err(`Failed to capture tab ${tabId} (tab may be frozen or not loaded)`)

        // 提取 base64 部分: "data:image/png;base64,XXXXX"
        const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '')

        return ok({
          tabId,
          format: 'png',
          sizeBytes: Buffer.from(base64, 'base64').length,
          data: base64
        })
      } catch (error: any) {
        return err(error?.message ?? String(error))
      }
    }
  )

  return 3
}
