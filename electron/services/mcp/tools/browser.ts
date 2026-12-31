import { screen } from 'electron'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { actionSchema, clearPointer, runAction, snapshot } from '../page-actions'
import { agentSpaces, webUrl } from '../spaces'
import type { ToolContext } from '../types'

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }] }
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : 'Browser operation failed'
  return { ...text(message.replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300)), isError: true }
}

async function screenshot(wc: Electron.WebContents, ctx: ToolContext, tabId: string) {
  const image = await ctx.webviewManager.capturePreview(tabId).catch(error => {
    if (error instanceof Error && /display surface not available/i.test(error.message)) return null
    throw error
  })
  if (!image || image.isEmpty()) throw new Error('No frame. Use browser_space show before retrying image, or read text in background.')
  const { width, height } = image.getSize()
  const scale = Math.min(1, 1280 / width, 960 / height)
  const small = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image
  const viewport = await wc.executeJavaScriptInIsolatedWorld(1027, [{ code: 'innerWidth + "x" + innerHeight' }])
  return { content: [
    { type: 'text' as const, text: `CSS viewport ${viewport}` },
    { type: 'image' as const, mimeType: 'image/jpeg', data: small.toJPEG(72).toString('base64') }
  ] }
}

export function registerBrowserTools(server: McpServer, ctx: ToolContext): number {
  server.tool('browser_space',
    'create(title,url) runs in background unless show. list active spaces. handoff until UI resume. finish keeps pages. delete cleans up your space, even after finish on this connection.',
    {
      op: z.enum(['create', 'list', 'containers', 'show', 'handoff', 'finish', 'delete']),
      space: z.string().optional(),
      title: z.string().trim().min(1).max(64).optional(),
      url: z.string().max(8192).optional(),
      containerId: z.string().optional(),
      show: z.boolean().optional()
    },
    async ({ op, space, title, url, containerId, show }) => {
      try {
        if (op === 'containers') return text(ctx.store.listContainers()
          .filter(c => c.type !== 'chrome').map(({ id, name }) => ({ id, name })))
        if (op === 'list') return text(agentSpaces.owned(ctx.sessionId)
          .map(({ id, state }) => ({ space: id, title: state.title, control: state.control })))
        if (op === 'create') {
          if (!title || !url) throw new Error('create requires title and url')
          const task = agentSpaces.create(ctx, { title, url, containerId, show }, tabId => {
            const wc = ctx.webviewManager.getWebContents(tabId)
            if (wc) clearPointer(wc)
          })
          return text({ space: task.id })
        }
        if (op === 'delete') {
          agentSpaces.delete(ctx, space ?? '')
          return text('ok')
        }
        const task = agentSpaces.get(ctx.sessionId, space)
        if (task.state.control === 'user') throw new Error('Under user control. Wait for resume.')
        if (op === 'handoff') {
          agentSpaces.handoff(task)
          return text('user control')
        }
        if (op === 'finish') agentSpaces.finish(task)
        else agentSpaces.show(task)
        return text('ok')
      } catch (error) { return failure(error) }
    })

  server.tool('browser_page',
    'Read viewport or navigate then act in order. Use latest ref or CSS x,y. fill:text, press:key, scroll:dy, wait:ms. Returns one text snapshot (2400 chars), none or JPEG.',
    {
      space: z.string(),
      url: z.string().max(8192).optional(),
      actions: z.array(actionSchema).max(16).optional(),
      view: z.enum(['text', 'none', 'image']).optional(),
      limit: z.number().int().min(80).max(12000).optional()
    },
    async ({ space, url, actions, view, limit }, extra) => {
      let step = 0
      try {
        const task = agentSpaces.get(ctx.sessionId, space)
        return await agentSpaces.run(task, async (check, signal) => {
          const wc: Electron.WebContents = await ctx.webviewManager.agentPage(
            task.tab.id, signal, url === undefined ? undefined : webUrl(url))
          check()
          for (const action of actions ?? []) {
            step++
            const scale = screen.getDisplayMatching(ctx.mainWindow!.getBounds()).scaleFactor
            await runAction(wc, action, check, scale)
            check()
          }
          step = 0
          if (view === 'none') return text('ok')
          if (view === 'image') return screenshot(wc, ctx, task.tab.id)
          const page = await snapshot(wc, limit)
          const location = URL.parse(wc.getURL())
          const path = location ? (location.origin + location.pathname).slice(0, 180) : ''
          return text(`${wc.getTitle().slice(0, 100)} ${path}\n${page}`.trim())
        }, extra.signal)
      } catch (error) {
        if (step && error instanceof Error) return failure(new Error(`Step ${step}: ${error.message}`))
        return failure(error)
      }
    })
  return 2
}
