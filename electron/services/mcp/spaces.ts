import type { AgentSpace, CursorOptions, SpaceControl } from '../../../shared/mcp'
import type { Tab, Workspace } from '../../../shared/models'
import { pluginEventBus } from '../plugin-event-bus'
import type { ToolContext } from './types'
import type { WorkflowDraft } from './workflow-draft'
import type { ScriptDraft } from '../script-recording'
import type { DebugSession } from './debug-session'

export const pauseMessage = 'JavaScript paused. Use browser_debugger status then resume. Do not replay actions.'

interface Task {
  id: string
  ctx: ToolContext
  workspace: Workspace
  tab: Tab
  attached: boolean
  cursor: CursorOptions
  draft: WorkflowDraft
  state: AgentSpace
  clearPointer: () => void
  running?: AbortController
  debug?: DebugSession
  script?: ScriptDraft
  dom?: { origin: string; lines: string[] }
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
  // finish 后允许同一连接补存最近的流程。停止、取消和断开连接不保留草稿。
  private drafts = new Map<string, Map<string, WorkflowDraft>>()
  // finish 后只保留当前连接的清理权限，不保留页面控制权或 WebContents。
  private finished = new Map<string, { sessionId: string; workspaceId: string; tabId: string }>()
  // 停止后仍保留用户页面。旧 SSE 工具不得通过 tabId 继续操作它。
  private protectedTabs = new Set<string>()
  private sequence = 0

  constructor() {
    pluginEventBus.on('tab:closed', ({ tabId }: { tabId: string }) => {
      this.protectedTabs.delete(tabId)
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
  }, clearPointer: (tabId: string) => void, cursor?: Partial<CursorOptions>) {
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
    ctx.webviewManager.registerPendingView(tab.id, '', containerId || '', url, undefined, false)
    const task = this.start(ctx, workspace, tab, false, !!options.show, clearPointer, cursor)
    ctx.webviewManager.ensureWebContentsForTab(tab.id)
    return task
  }

  attach(ctx: ToolContext, tabId: string, show: boolean, clearPointer: (tabId: string) => void,
    cursor?: Partial<CursorOptions>) {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) throw new Error('SessionBox window unavailable')
    if (this.tasks.size >= 12) throw new Error('Finish a workspace first (12 active)')
    const tab = ctx.store.listTabs().find(t => t.id === tabId)
    const wc = ctx.webviewManager.getWebContents(tabId)
    if (!tab || !wc || tab.opensInChrome) throw new Error('Open the tab in SessionBox first')
    webUrl(wc.getURL())
    const page = tab.pageId ? ctx.store.getPageById(tab.pageId) : undefined
    const workspaceId = (page ? ctx.store.getGroupById(page.groupId)?.workspaceId : tab.workspaceId) || '__default__'
    const workspace = ctx.store.listWorkspaces().find(w => w.id === workspaceId)
    if (!workspace) throw new Error('Workspace unavailable')
    if (this.tasks.has(workspace.id) || [...this.tasks.values()].some(t => t.tab.id === tabId)) {
      throw new Error('Tab or workspace already in use')
    }
    return this.start(ctx, workspace, tab, true, show, clearPointer, cursor)
  }

  private start(ctx: ToolContext, workspace: Workspace, tab: Tab, attached: boolean, show: boolean,
    clearPointer: (tabId: string) => void, cursor: Partial<CursorOptions> = {}) {
    const title = attached && tab.title ? tab.title.slice(0, 80) : workspace.title
    const { humanize = true, cursorSpeed = 1, idleMotion = true } = cursor
    const task: Task = {
      id: 's' + ++this.sequence, ctx: { ...ctx }, workspace, tab, attached, clearPointer: () => clearPointer(tab.id),
      cursor: { humanize, cursorSpeed, idleMotion: humanize && idleMotion },
      draft: { steps: [], fields: [] },
      state: { workspaceId: workspace.id, tabId: tab.id, title, control: 'agent' }
    }
    this.tasks.set(workspace.id, task)
    if (!attached) this.protectedTabs.add(tab.id)
    this.syncControls(task)
    if (!attached || show) this.show(task, show)
    this.notify(task)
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
    if (this.protectedTabs.has(tabId) || [...this.tasks.values()].some(t => t.tab.id === tabId)) {
      throw new Error('Protected tab. Use browser_page while in control.')
    }
  }

  async runControlled<T>(ctx: ToolContext, tabId: string,
    operation: (check: () => void, cursor: CursorOptions) => Promise<T>): Promise<T> {
    const task = this.owned(ctx.sessionId).find(t => t.tab.id === tabId)
    if (!task) throw new Error('Control required. Use browser_space attach(tabId) on this connection first.')
    return this.run(task, check => operation(check, task.cursor))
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
    if (task.running) throw new Error('Space busy')
    this.control(task.workspace.id, 'stop')
    if (task.draft.steps.length) {
      const drafts = this.drafts.get(task.ctx.sessionId) ?? new Map<string, WorkflowDraft>()
      if (drafts.size >= 12) drafts.delete(drafts.keys().next().value!)
      drafts.set(task.id, task.draft)
      this.drafts.set(task.ctx.sessionId, drafts)
    }
    if (!task.attached) this.finished.set(task.id, { sessionId: task.ctx.sessionId, workspaceId: task.workspace.id, tabId: task.tab.id })
  }

  workflow(sessionId: string, id: string) {
    const draft = this.drafts.get(sessionId)?.get(id)
    if (draft) return draft
    const task = this.get(sessionId, id)
    if (task.state.control !== 'agent' || task.running) throw new Error('Space busy or under user control')
    return task.draft
  }

  delete(ctx: ToolContext, id: string) {
    const task = this.owned(ctx.sessionId).find(t => t.id === id)
    const record = this.finished.get(id)
    if (!task && record?.sessionId !== ctx.sessionId) throw new Error('Unknown space for this connection')
    if (task?.attached) throw new Error('Cannot delete an attached workspace')
    if (task?.state.control === 'user') throw new Error('Under user control. Wait for resume.')
    if (task?.running) throw new Error('Space busy')
    const win = ctx.mainWindow
    if (!win || win.isDestroyed()) throw new Error('SessionBox window unavailable')
    const { workspaceId, tabId } = task?.state ?? record!
    if (this.tasks.has(workspaceId) && this.tasks.get(workspaceId) !== task) throw new Error('Workspace in use')
    ctx.store.deleteAgentWorkspace(workspaceId, tabId)
    this.drafts.get(ctx.sessionId)?.delete(id)
    this.finished.delete(id)
    ctx.webviewManager.destroyView(tabId)
    win.webContents.send('on:mcp:deleted', { workspaceId })
    win.webContents.send('on:tab:removed', tabId)
  }

  private notify(task: Task) {
    const win = task.ctx.mainWindow
    if (win && !win.isDestroyed()) win.webContents.send('on:mcp:spaces', this.list())
  }

  private syncControls(task: Task) {
    const id = task.workspace.id
    task.ctx.webviewManager.setAgentActive(task.tab.id, task.state.control === 'agent',
      this.tasks.has(id) ? action => this.control(id, action) : undefined, task.cursor)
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
      task.script = task.dom = undefined
      task.debug?.close()
      task.clearPointer()
    } else {
      throw new Error('Invalid control action')
    }
    this.syncControls(task)
    this.notify(task)
  }

  disconnect(sessionId: string) {
    this.drafts.delete(sessionId)
    for (const task of this.owned(sessionId)) this.control(task.workspace.id, 'stop')
    for (const [id, record] of this.finished) {
      if (record.sessionId === sessionId) this.finished.delete(id)
    }
  }

  async run<T>(task: Task, fn: (check: () => void, signal: AbortSignal) => Promise<T>, caller?: AbortSignal,
    timeoutMs = 25_000) {
    if (task.state.control !== 'agent') throw new Error('Under user control. Wait for resume.')
    if (task.running) throw new Error('Space busy')
    if (task.debug?.isPaused) throw Error(pauseMessage)
    const controller = task.running = new AbortController()
    const signal = AbortSignal.any(caller ? [controller.signal, caller] : [controller.signal])
    const timer = setTimeout(() => controller.abort(new Error('Browser task timed out')), timeoutMs)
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
