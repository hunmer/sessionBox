import type { AgentSpace, SpaceControl } from '../../../shared/mcp'
import type { Tab, Workspace } from '../../../shared/models'
import { pluginEventBus } from '../plugin-event-bus'
import type { ToolContext } from './types'

interface Task {
  id: string
  ctx: ToolContext
  workspace: Workspace
  tab: Tab
  state: AgentSpace
  clearPointer: () => void
  running?: AbortController
}

export function webUrl(url: string): string {
  const parsed = URL.parse(url)
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Expected HTTP(S) URL without credentials')
  }
  return parsed.href
}

class AgentSpaces {
  private tasks = new Map<string, Task>()
  // finish 后只保留当前连接的清理权限，不保留页面控制权或 WebContents。
  private finished = new Map<string, { sessionId: string; workspaceId: string; tabId: string }>()
  // 停止后仍保留用户页面。旧 SSE 工具不得通过 tabId 继续操作它。
  private protectedTabs = new Set<string>()
  private sequence = 0

  constructor() {
    pluginEventBus.on('tab:closed', ({ tabId }: { tabId: string }) => {
      if (!this.protectedTabs.delete(tabId)) return
      for (const task of this.tasks.values()) {
        if (task.tab.id === tabId) this.control(task.workspace.id, 'stop')
      }
    })
    pluginEventBus.on('workspace:deleted', (id: string) => {
      if (this.tasks.has(id)) this.control(id, 'stop')
      for (const [key, record] of this.finished) {
        if (record.workspaceId === id) this.finished.delete(key)
      }
    })
  }

  create(ctx: ToolContext, options: {
    title: string; url: string; containerId?: string; show?: boolean
  }, clearPointer: (tabId: string) => void) {
    const url = webUrl(options.url)
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) throw new Error('SessionBox window unavailable')
    if (this.tasks.size >= 12) throw new Error('Finish a workspace first (12 active)')
    const { containerId } = options
    if (containerId) {
      const container = ctx.store.getContainerById(containerId)
      if (!container || container.type === 'chrome') throw new Error('Unknown or external container')
    }
    const order = (ctx.store.listTabs().at(-1)?.order ?? -1) + 1
    const workspace = ctx.store.createAgentWorkspace(options.title)
    const tab = ctx.store.createTab({
      pageId: '', title: options.title, workspaceId: workspace.id, order,
      url, originUrl: url, standaloneContainerId: containerId
    })
    const task: Task = {
      id: 's' + ++this.sequence, ctx, workspace, tab, clearPointer: () => clearPointer(tab.id),
      state: { workspaceId: workspace.id, tabId: tab.id, title: workspace.title, control: 'agent' }
    }
    this.tasks.set(workspace.id, task)
    this.protectedTabs.add(tab.id)
    ctx.webviewManager.registerPendingView(tab.id, '', containerId || '', url, undefined, false)
    ctx.webviewManager.setAgentActive(tab.id, true)
    this.show(task, !!options.show)
    this.notify(task)
    ctx.webviewManager.ensureWebContentsForTab(tab.id)
    return task
  }

  list(): AgentSpace[] {
    return [...this.tasks.values()].map(task => ({ ...task.state }))
  }

  owned(sessionId: string) {
    return [...this.tasks.values()].filter(task => task.ctx.sessionId === sessionId)
  }

  get(sessionId: string, id?: string) {
    const task = this.owned(sessionId).find(task => task.id === id)
    if (!task) throw new Error('Unknown space for this connection')
    return task
  }

  assertLegacyAllowed(tabId: string) {
    if (this.protectedTabs.has(tabId)) throw new Error('Protected tab. Use browser_page while in control.')
  }

  show(task: Task, activate = true) {
    const { ctx, workspace, tab } = task
    ctx.mainWindow?.webContents.send('on:mcp:open', { workspace, tab, activate })
  }

  handoff(task: Task) {
    this.control(task.workspace.id, 'takeover')
    this.show(task)
  }

  finish(task: Task) {
    if (task.state.control !== 'agent') throw new Error('Under user control. Wait for resume.')
    this.control(task.workspace.id, 'stop')
    this.finished.set(task.id, { sessionId: task.ctx.sessionId, workspaceId: task.workspace.id, tabId: task.tab.id })
  }

  delete(ctx: ToolContext, id: string) {
    const task = this.owned(ctx.sessionId).find(t => t.id === id)
    const record = this.finished.get(id)
    if (!task && record?.sessionId !== ctx.sessionId) throw new Error('Unknown space for this connection')
    if (task?.state.control === 'user') throw new Error('Under user control. Wait for resume.')
    if (task?.running) throw new Error('Space busy')
    const win = ctx.mainWindow
    if (!win || win.isDestroyed()) throw new Error('SessionBox window unavailable')
    const { workspaceId, tabId } = task?.state ?? record!
    ctx.store.deleteAgentWorkspace(workspaceId, tabId)
    this.finished.delete(id)
    ctx.webviewManager.destroyView(tabId)
    win.webContents.send('on:mcp:deleted', { workspaceId })
    win.webContents.send('on:tab:removed', tabId)
  }

  private notify(task: Task) {
    const win = task.ctx.mainWindow
    if (win && !win.isDestroyed()) win.webContents.send('on:mcp:spaces', this.list())
  }

  control(workspaceId: string, action: SpaceControl) {
    const task = this.tasks.get(workspaceId)
    if (!task) throw new Error('Space ended')
    if (action === 'resume') {
      if (task.state.control !== 'user') return
      task.state.control = 'agent'
    } else if (action === 'takeover' || action === 'stop') {
      task.state.control = 'user'
      if (action === 'stop') this.tasks.delete(workspaceId)
      task.running?.abort(new Error('User took control or stopped the task'))
      task.clearPointer()
    } else {
      throw new Error('Invalid control action')
    }
    task.ctx.webviewManager.setAgentActive(task.tab.id, task.state.control === 'agent')
    this.notify(task)
  }

  disconnect(sessionId: string) {
    for (const task of this.owned(sessionId)) this.control(task.workspace.id, 'stop')
    for (const [id, record] of this.finished) {
      if (record.sessionId === sessionId) this.finished.delete(id)
    }
  }

  async run<T>(task: Task, fn: (check: () => void, signal: AbortSignal) => Promise<T>, caller?: AbortSignal) {
    if (task.state.control !== 'agent') throw new Error('Under user control. Wait for resume.')
    if (task.running) throw new Error('Space busy')
    const controller = task.running = new AbortController()
    const signal = AbortSignal.any(caller ? [controller.signal, caller] : [controller.signal])
    const timer = setTimeout(() => controller.abort(new Error('Browser task timed out')), 25_000)
    const check = () => signal.throwIfAborted()
    try {
      check()
      const cancelled = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      const result = await Promise.race([fn(check, signal), cancelled])
      check()
      return result
    } finally {
      clearTimeout(timer)
      task.running = undefined
    }
  }
}

export const agentSpaces = new AgentSpaces()
