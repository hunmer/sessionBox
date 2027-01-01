import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { agentSpaces } from '../spaces'
import { executeScript, listScripts, loadScript, pageOrigin, saveScript } from '../../script-recording'
import type { ToolContext } from '../types'

// 独立世界读取结构和可见文字，忽略表单值、脚本、样式和任意属性。
async function domSnapshot(wc: Electron.WebContents): Promise<string[]> {
  return wc.executeJavaScriptInIsolatedWorld(1027, [{ code: `(() => {
    const lines = []
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT)
    while (walker.nextNode() && lines.length < 500) {
      const el = walker.currentNode
      if (!el.getClientRects().length) continue
      const text = el.firstChild?.nodeType === 3 ? el.firstChild.data.trim().slice(0,120) : ''
      lines.push(el.localName + (el.id ? '#'+el.id.slice(0,60) : '') + (text ? ' '+text : ''))
    }
    return lines
  })()` }])
}

function difference(before: string[], after: string[]) {
  const counts = new Map<string, number>()
  for (const value of before) counts.set(value, (counts.get(value) ?? 0) - 1)
  for (const value of after) counts.set(value, (counts.get(value) ?? 0) + 1)
  const changes = [...counts].filter(([, delta]) => delta)
  return { changes: changes.slice(0, 80).map(([element, delta]) => ({ element, delta })), truncated: changes.length > 80 }
}

export function registerScriptTool(server: McpServer, ctx: ToolContext) {
  server.tool('browser_script',
    'execute async JS body (return JSON, use params), optional verify expression over result, params and DOM. Save last successful execution by title to Recordings. List/get/run same-origin scripts by id. Snapshot before actions, diff after.',
    {
      space: z.string(), op: z.enum(['execute', 'save', 'list', 'get', 'run', 'snapshot', 'diff']),
      code: z.string().trim().min(1).max(65536).optional(), verify: z.string().trim().min(1).max(4096).optional(),
      params: z.record(z.string(), z.unknown()).optional(), title: z.string().trim().min(1).max(64).optional(),
      id: z.string().max(64).optional()
    },
    async ({ space, op, code, verify, params = {}, title, id }, extra) => {
      try {
        const task = agentSpaces.get(ctx.sessionId, space)
        const data = await agentSpaces.run(task, async check => {
          const wc = ctx.webviewManager.getWebContents(task.tab.id)
          if (!wc) throw Error('目标标签页不存在')
          const origin = pageOrigin(wc.getURL())
          if (op === 'list') return listScripts(origin)
          if (op === 'get') return loadScript(id ?? '', origin)
          if (op === 'save') {
            if (!title || !task.script || task.script.origin !== origin || code || verify) {
              throw Error('请先在当前站点成功执行脚本，再仅传 title 保存')
            }
            return saveScript(task.script, title, check)
          }
          if (op === 'snapshot' || op === 'diff') {
            const lines = await domSnapshot(wc)
            check()
            if (op === 'diff') {
              if (task.dom?.origin !== origin) throw Error('请先在当前站点 snapshot')
              return difference(task.dom.lines, lines)
            }
            task.dom = { origin, lines }
            return { elements: lines.length }
          }
          task.script = undefined
          if (op === 'execute' && !code) throw Error('execute requires code')
          const draft = op === 'run' ? await loadScript(id ?? '', origin)
            : { code: code!, verify, origin, keys: Object.keys(params) }
          check()
          const result = await executeScript(wc, draft, params)
          check()
          if (result.success && op === 'execute') task.script = draft
          return result
        }, extra.signal)
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] }
      } catch (error) {
        const message = error instanceof Error ? error.message : '脚本执行失败'
        return { isError: true, content: [{ type: 'text' as const, text: message.replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300) }] }
      }
    })
  return 1
}
