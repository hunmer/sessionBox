import { screen } from 'electron'
import { registerScriptTool } from './script'
import { registerDebugTools } from './debug'
import type { WorkflowTarget } from '../../../../shared/workflow'
import { recordStep, saveWorkflow } from '../workflow-draft'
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

async function screenshot(wc: Electron.WebContents, ctx: ToolContext, tabId: string, check: () => void) {
  const image = await ctx.webviewManager.capturePreview(tabId).catch(error => {
    if (error instanceof Error && /display surface not available/i.test(error.message)) return null
    throw error
  })
  if (!image || image.isEmpty()) throw new Error('No frame. Use browser_space show before retrying image, or read text in background.')
  const { width, height } = image.getSize()
  const scale = Math.min(1, 1280 / width, 960 / height)
  const small = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image
  check()
  const viewport = await wc.executeJavaScriptInIsolatedWorld(1027, [{ code: 'innerWidth + "x" + innerHeight' }])
  return { content: [
    { type: 'text' as const, text: `CSS viewport ${viewport}` },
    { type: 'image' as const, mimeType: 'image/jpeg', data: small.toJPEG(72).toString('base64') }
  ] }
}

export function registerBrowserTools(server: McpServer, ctx: ToolContext): number {
  const notices = z.array(z.string().trim().min(1).max(100)).max(8).optional()
  server.tool('browser_space',
    'tabs lists open pages. attach(tabId) takes control. create(title,url) starts a workspace. Both default to humanize and idleMotion on, cursorSpeed 1. list tasks. handoff until UI resume. finish releases. delete only your created workspace. save_preset(space,title) saves successful actions as a reusable form.',
    {
      op: z.enum(['tabs', 'attach', 'create', 'list', 'containers', 'show', 'handoff', 'finish', 'delete', 'save_preset']),
      tabId: z.string().optional(),
      space: z.string().optional(),
      title: z.string().trim().min(1).max(64).optional(),
      completion: z.object({
        successUrl: z.string().max(2048).optional(), success: notices, failure: notices, pending: notices
      }).optional(),
      url: z.string().max(8192).optional(),
      containerId: z.string().optional(),
      show: z.boolean().optional(),
      humanize: z.boolean().optional(),
      cursorSpeed: z.number().min(0.5).max(2).optional(),
      idleMotion: z.boolean().optional()
    },
    async ({ op, space, tabId, title, url, containerId, show, completion, ...cursor }) => {
      try {
        if (op === 'save_preset') {
          if (!space || !title) throw new Error('save_preset requires space and title')
          return text(await saveWorkflow(agentSpaces.workflow(ctx.sessionId, space), title, completion))
        }
        if (op === 'tabs') {
          const active = ctx.webviewManager.getActiveTabId()
          return text(ctx.store.listTabs().flatMap(tab => {
            const wc = ctx.webviewManager.getWebContents(tab.id)
            const location = wc && URL.parse(wc.getURL())
            if (!wc || !location || !['http:', 'https:'].includes(location.protocol)) return []
            return [{ tabId: tab.id, title: wc.getTitle().slice(0, 80), origin: location.origin,
              active: tab.id === active || undefined }]
          }))
        }
        if (op === 'containers') return text(ctx.store.listContainers()
          .filter(c => c.type !== 'chrome').map(({ id, name }) => ({ id, name })))
        if (op === 'list') return text(agentSpaces.owned(ctx.sessionId)
          .map(({ id, state }) => ({ space: id, title: state.title, control: state.control })))
        const clear = (id: string) => {
          const wc = ctx.webviewManager.getWebContents(id)
          if (wc) clearPointer(wc)
        }
        if (op === 'attach') {
          if (!tabId) throw new Error('attach requires tabId from tabs')
          const task = agentSpaces.attach(ctx, tabId, !!show, clear, cursor)
          return text({ space: task.id })
        }
        if (op === 'create') {
          if (!title || !url) throw new Error('create requires title and url')
          const task = agentSpaces.create(ctx, { title, url, containerId, show }, clear, cursor)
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
    'Read viewport or navigate then act in order. Use latest ref or CSS x,y. fill/select/check/file use text (value, true/false or absolute file path). press:key, scroll:dy, wait:ms. Returns one text snapshot (2400 chars), none or JPEG.',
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
          if (url !== undefined) recordStep(task.draft, url, { op: 'navigate' })
          for (const action of actions ?? []) {
            step++
            const scale = screen.getDisplayMatching(ctx.mainWindow!.getBounds()).scaleFactor
            const before = wc.getURL()
            let target: WorkflowTarget | undefined
            await runAction(wc, action, check, scale, task.cursor, 'native', data => { target = data })
            check()
            recordStep(task.draft, before, action, target)
          }
          step = 0
          if (view === 'none') return text('ok')
          if (view === 'image') return screenshot(wc, ctx, task.tab.id, check)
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
  return 2 + registerDebugTools(server, ctx) + registerScriptTool(server, ctx)
}
