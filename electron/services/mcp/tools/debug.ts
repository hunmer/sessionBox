import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { DebugSession } from '../debug-session'
import { agentSpaces, pauseMessage } from '../spaces'
import type { ToolContext } from '../types'

const id = z.string().min(1).max(1024).optional()
const paging = { space: z.string(), offset: z.int().nonnegative().optional(), limit: z.int().min(1).max(100).optional() }
const location = { formatted: z.boolean().optional(), scriptId: id, line: z.int().positive().optional(), column: z.int().positive().optional() }
const network = z.object({
  ...paging, op: z.enum(['start', 'stop', 'list', 'detail', 'body', 'console', 'websocket', 'clear']),
  requestId: id, filter: id, asyncStacks: z.boolean().optional()
})
const source = z.object({ ...paging, ...location, op: z.enum(['list', 'search', 'read']), query: id, filter: id, requestId: id, frame: z.int().nonnegative().optional() })
const debuggerArgs = z.object({
  ...paging, ...location, op: z.enum(['status', 'set', 'xhr', 'remove', 'pause', 'resume', 'stepInto', 'stepOver', 'stepOut', 'variables', 'listeners', 'close']),
  selector: id, condition: id, breakpointId: z.string().max(2048).optional(), url: id,
  frame: z.int().nonnegative().optional(), scope: z.int().nonnegative().optional()
})
export type NetworkArgs = z.infer<typeof network>
export type SourceArgs = z.infer<typeof source>
export type DebugArgs = z.infer<typeof debuggerArgs>

export function registerDebugTools(server: McpServer, ctx: ToolContext) {
  async function run(space: string, action: (session: DebugSession) => Promise<unknown>) {
    try {
      const task = agentSpaces.get(ctx.sessionId, space)
      if (task.state.control !== 'agent') throw Error('Under user control. Wait for resume.')
      const wc = ctx.webviewManager.getWebContents(task.tab.id)
      if (task.debug && task.debug.wc !== wc) task.debug.close()
      if (!wc) throw Error('Tab unavailable')
      if (!task.debug && task.running) throw Error('Start debugging before page actions')
      const session = task.debug ??= new DebugSession(wc,
        () => task.running?.abort(Error(pauseMessage)), () => { task.debug = undefined })
      if (session.busy) throw Error('Debug command in progress')
      session.busy = true
      try {
        const data = await action(session)
        if (task.state.control !== 'agent') throw Error('Control ended')
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] }
      } finally {
        session.busy = false
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Debug operation failed'
      return { isError: true, content: [{ type: 'text' as const, text: message.replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300) }] }
    }
  }
  server.tool('browser_network',
    'Start before actions (asyncStacks enables debugger for async traces). Filter list, console or websocket. detail/body need requestId. Body offset in characters. Stop retains records, clear erases.',
    network.shape, args => run(args.space, async s => {
      if (args.op === 'start' && args.asyncStacks) await s.enable()
      return s.network.run(args, s.send)
    }))
  server.tool('browser_source',
    'List or search JS (literal query, optional scriptId or URL filter, offset counts scripts or matches within scriptId). Read scriptId from 1-based line/column or requestId + frame. formatted uses pretty coordinates for read/search by scriptId.',
    source.shape, args => run(args.space, s => s.source(args)))
  server.tool('browser_debugger',
    'listeners by CSS selector. Set with scriptId and 1-based line/column (formatted for pretty code), xhr with URL substring. Remove by breakpointId. Status shows frames and scopes (0-based) for variables. Poll status after stepping. Close ends all debugging and capture.',
    debuggerArgs.shape, args => run(args.space, async s => {
      if (args.op !== 'close') return s.debug(args)
      s.close()
      return { closed: true }
    }))
  return 3
}
