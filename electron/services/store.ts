import { mergeRows, type Backup } from '../../shared/data-management'
import Store from 'electron-store'
import { randomUUID } from 'crypto'
import { pluginEventBus } from './plugin-event-bus'

import type {
  Proxy, Workspace, Group, Container, Page,
  Tab, Extension, SearchEngine, SplitLayoutData, SavedSplitSchemeData,
  TabImplementation,
} from '../../shared/models'

export type {
  Proxy, Workspace, Group, Container, Page,
  Tab, BookmarkFolder, Bookmark, Extension, PasswordField,
  PasswordEntry, SearchEngine, SplitLayoutData, SavedSplitSchemeData, TabImplementation,
} from '../../shared/models'

// 窗口状态
export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized: boolean
}

// 快捷键绑定（仅存储用户自定义的）
export interface ShortcutBindingStore {
  id: string
  accelerator: string
  global: boolean
  enabled?: boolean
}

// Tray 独立窗口尺寸
export interface TrayWindowSizes {
  newWindow: { width: number; height: number }
  desktop: { width: number; height: number }
  mobile: { width: number; height: number }
}

export interface FloatingBallState {
  id: string
  pageId: string
  mode: 'desktop' | 'mobile'
  x: number
  y: number
}

// AI Provider
export interface AIProviderStore {
  id: string
  name: string
  apiBase: string
  apiKey: string
  models: AIModelStore[]
  enabled: boolean
  createdAt: number
}

export interface AIModelStore {
  id: string
  name: string
  providerId: string
  maxTokens: number
  supportsVision: boolean
  supportsThinking: boolean
}

// 更新源配置
export interface UpdateSource {
  id: string
  name: string
  type: 'github' | 'generic'
  // GitHub 源字段
  owner?: string
  repo?: string
  // Generic 源字段
  url?: string
}

interface StoreSchema {
  workspaces: Workspace[]
  defaultWorkspaceId: string
  groups: Group[]
  containers: Container[]
  pages: Page[]
  proxies: Proxy[]
  tabs: Tab[]
  extensions: Extension[]
  containerExtensions: Record<string, string[]>  // containerId -> extensionIds
  windowState: WindowState
  tabFreezeMinutes: number
  restoreLastUrl: boolean
  tabImplementation: TabImplementation
  minimizeOnClose: boolean
  shortcuts: ShortcutBindingStore[]
  mutedSites: string[]  // 默认静音的网站域名列表
  splitStates: Record<string, SplitLayoutData>
  splitSchemes: SavedSplitSchemeData[]
  trayWindowSizes: TrayWindowSizes
  floatingBallStates: FloatingBallState[]
  updateSources: UpdateSource[]
  activeUpdateSourceId: string
  snifferDomains: string[]
  searchEngines: SearchEngine[]
  defaultSearchEngineId: string
  defaultContainerId: string  // 默认容器 ID，用于外部链接打开
  zoomPreferences: Record<string, number>  // pageId -> zoomLevel 缩放偏好持久化
  aiProviders: AIProviderStore[]
}

const DEFAULT_WORKSPACE_ID = '__default__'
export const BOOKMARK_BAR_FOLDER_ID = '__bookmark_bar__'

const defaults: StoreSchema = {
  workspaces: [{ id: DEFAULT_WORKSPACE_ID, title: '默认工作区', color: '#3b82f6', order: 0, isDefault: true }],
  defaultWorkspaceId: '__active__',
  groups: [],
  containers: [{ id: 'default', name: '默认容器', icon: '📦', order: 0 }],
  pages: [],
  proxies: [],
  tabs: [],
  extensions: [],
  containerExtensions: {},
  windowState: { width: 1280, height: 800, isMaximized: false },
  tabFreezeMinutes: 0, // 0 = 禁用冻结
  restoreLastUrl: false,
  tabImplementation: 'webview',
  minimizeOnClose: true,
  shortcuts: [],
  mutedSites: [],
  splitStates: {},
  splitSchemes: [],
  trayWindowSizes: {
    newWindow: { width: 1280, height: 800 },
    desktop: { width: 480, height: 270 },
    mobile: { width: 270, height: 480 }
  },
  floatingBallStates: [],
  updateSources: [
    { id: 'github', name: 'GitHub', type: 'github', owner: 'hunmer', repo: 'sessionBox' }
  ],
  activeUpdateSourceId: 'github',
  snifferDomains: [],
  searchEngines: [
    { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s', icon: 'Search' },
    { id: 'baidu', name: '百度', url: 'https://www.baidu.com/s?wd=%s', icon: 'Search' },
    { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s', icon: 'Search' },
    { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', icon: 'Search' },
    { id: 'github', name: 'GitHub', url: 'https://github.com/search?q=%s', icon: 'Search' },
  ],
  defaultSearchEngineId: 'google',
  defaultContainerId: 'default',
  zoomPreferences: {},
  aiProviders: [],
}

const store = new Store<StoreSchema>({ defaults })

export function manageAccounts(data?: Extract<Backup, { type: 'accounts' }>) {
  const current = store.store
  if (data) {
    store.set({
      workspaces: mergeRows(current.workspaces, data.workspaces),
      groups: mergeRows(current.groups, data.groups),
      containers: mergeRows(current.containers, data.containers),
      pages: mergeRows(current.pages, data.pages),
    })
    return
  }
  if (current.tabs.length) throw new Error('请先关闭所有标签页')
  store.set({
    workspaces: defaults.workspaces, defaultWorkspaceId: defaults.defaultWorkspaceId,
    containers: defaults.containers, defaultContainerId: defaults.defaultContainerId,
    groups: [], pages: [], containerExtensions: {}, splitStates: {},
    floatingBallStates: [], zoomPreferences: {},
  })
}

export function clearProxies() {
  const { containers, groups, pages } = store.store
  store.set({
    proxies: [],
    containers: containers.map(({ proxyId, ...row }) => row),
    groups: groups.map(({ proxyId, ...row }) => row),
    pages: pages.map(({ proxyId, ...row }) => row),
  })
}

// 通用 CRUD 辅助
function getCollection<K extends keyof StoreSchema>(key: K): StoreSchema[K] {
  return store.get(key, defaults[key])
}

function setCollection<K extends keyof StoreSchema>(key: K, value: StoreSchema[K]): void {
  store.set(key, value)
}

// ====== 工作区操作 ======

export function listWorkspaces(): Workspace[] {
  return getCollection('workspaces').sort((a, b) => a.order - b.order)
}

export function createWorkspace(title: string, color: string, icon?: string): Workspace {
  return insertWorkspace(title, 'user', color, icon)
}

export function createAgentWorkspace(title: string): Workspace {
  return insertWorkspace(title, 'agent', '#4385ef')
}

function insertWorkspace(title: string, source: 'agent' | 'user', color: string, icon?: string): Workspace {
  const workspaces = getCollection('workspaces')
  const workspace: Workspace = {
    id: randomUUID(),
    source,
    title,
    color,
    order: workspaces.length
  }
  if (icon) workspace.icon = icon
  workspaces.push(workspace)
  setCollection('workspaces', workspaces)
  try { pluginEventBus.emit('workspace:created', workspace) } catch {}
  return workspace
}

export function updateWorkspace(id: string, data: Partial<Omit<Workspace, 'id' | 'source'>>): void {
  const workspaces = getCollection('workspaces')
  const idx = workspaces.findIndex((w) => w.id === id)
  if (idx === -1) throw new Error(`工作区 ${id} 不存在`)
  // IPC 参数不受 TS 类型约束，禁止通过普通编辑改写来源和标识。
  const { id: _id, source: _source, ...changes } = data as Partial<Workspace>
  workspaces[idx] = { ...workspaces[idx], ...changes }
  setCollection('workspaces', workspaces)
  try { pluginEventBus.emit('workspace:updated', { id, ...changes }) } catch {}
}

export function deleteAgentWorkspace(id: string, tabId: string): void {
  removeAgentWorkspace(id, { tabId })
}

export function deleteAgentWorkspaceFromMenu(id: string): string | undefined {
  return removeAgentWorkspace(id, 'menu')
}

// 用户主动清理时允许空工作区。MCP 只能删除该连接最初创建的标签。
function removalError(workspace: Workspace | undefined, defaultWorkspaceId: string, ownedTabs: Tab[],
  hasGroups: boolean, request: 'menu' | { tabId: string }): string | undefined {
  if (workspace?.source !== 'agent' || workspace.isDefault || workspace.id === DEFAULT_WORKSPACE_ID) {
    return request === 'menu' ? '只能快捷删除 Agent 创建的工作区' : 'Protected workspace'
  }
  if (workspace.id === defaultWorkspaceId) {
    return request === 'menu' ? '请先在设置中更改默认工作区' : 'Protected workspace'
  }
  const tab = ownedTabs[0]
  if (request === 'menu') {
    if (hasGroups) return '请先移出工作区中的分组'
    if (ownedTabs.length > 1 || tab?.pageId) return '请先移出或关闭额外标签和关联页面的标签'
    if (tab?.pinned) return '请先取消固定标签'
  } else if (ownedTabs.length !== 1 || tab.id !== request.tabId || tab.pageId || tab.pinned || hasGroups) {
    return 'Workspace changed. Leave it for the user.'
  }
}

function commitAgentRemoval({ workspaces, tabs, splitStates }: StoreSchema, ids: Set<string>): void {
  if (!ids.size) return
  for (const id of ids) delete splitStates[id]
  store.set({
    workspaces: workspaces.filter(w => !ids.has(w.id)),
    tabs: tabs.filter(t => !t.workspaceId || !ids.has(t.workspaceId)),
    splitStates
  })
  for (const id of ids) {
    try { pluginEventBus.emit('workspace:deleted', id) } catch {}
  }
}

function removeAgentWorkspace(id: string, request: 'menu' | { tabId: string }): string | undefined {
  const data = store.store
  const workspace = data.workspaces.find(w => w.id === id)
  const tabs = data.tabs.filter(t => t.workspaceId === id)
  const error = removalError(workspace, data.defaultWorkspaceId, tabs, data.groups.some(g => g.workspaceId === id), request)
  if (error) throw new Error(error)
  commitAgentRemoval(data, new Set([id]))
  return tabs[0]?.id
}

export function clearFinishedAgentWorkspaces(active: ReadonlySet<string>) {
  const data = store.store
  const byWorkspace = Map.groupBy(data.tabs, tab => tab.workspaceId)
  const grouped = new Set(data.groups.map(group => group.workspaceId))
  const ids = new Set<string>()
  const tabIds: string[] = []
  let skipped = 0
  for (const ws of data.workspaces) {
    if (ws.source !== 'agent' || active.has(ws.id)) continue
    const tabs = byWorkspace.get(ws.id) ?? []
    if (removalError(ws, data.defaultWorkspaceId, tabs, grouped.has(ws.id), 'menu')) {
      skipped++
      continue
    }
    ids.add(ws.id)
    if (tabs[0]) tabIds.push(tabs[0].id)
  }
  commitAgentRemoval(data, ids)
  return { workspaceIds: [...ids], tabIds, skipped }
}

export function deleteWorkspace(id: string): void {
  if (id === DEFAULT_WORKSPACE_ID) throw new Error('默认工作区不可删除')
  // 将该工作区下的分组移回默认工作区
  const groups = getCollection('groups').map((g) =>
    g.workspaceId === id ? { ...g, workspaceId: DEFAULT_WORKSPACE_ID } : g
  )
  setCollection('groups', groups)
  const workspaces = getCollection('workspaces').filter((w) => w.id !== id)
  setCollection('workspaces', workspaces)
  try { pluginEventBus.emit('workspace:deleted', id) } catch {}
}

export function reorderWorkspaces(workspaceIds: string[]): void {
  const workspaces = getCollection('workspaces')
  workspaceIds.forEach((id, order) => {
    const w = workspaces.find((w) => w.id === id)
    if (w) w.order = order
  })
  setCollection('workspaces', workspaces)
  try { pluginEventBus.emit('workspace:reordered', workspaceIds) } catch {}
}

// ====== 分组操作 ======

export function listGroups(): Group[] {
  return getCollection('groups').sort((a, b) => a.order - b.order)
}

export function createGroup(name: string, color?: string, workspaceId?: string, proxyId?: string, icon?: string): Group {
  const groups = getCollection('groups')
  const group: Group = {
    id: randomUUID(),
    name,
    order: groups.length,
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {}),
    workspaceId: workspaceId || DEFAULT_WORKSPACE_ID,
    ...(proxyId ? { proxyId } : {})
  }
  groups.push(group)
  setCollection('groups', groups)
  try { pluginEventBus.emit('group:created', group) } catch {}
  return group
}

export function updateGroup(id: string, data: Partial<Omit<Group, 'id'>>): void {
  const groups = getCollection('groups')
  const idx = groups.findIndex((g) => g.id === id)
  if (idx === -1) throw new Error(`分组 ${id} 不存在`)
  groups[idx] = { ...groups[idx], ...data }
  setCollection('groups', groups)
  try { pluginEventBus.emit('group:updated', { id, ...data }) } catch {}
}

export function deleteGroup(id: string): void {
  const groups = getCollection('groups')
  const group = groups.find((g) => g.id === id)
  setCollection('groups', groups.filter((g) => g.id !== id))
  try { pluginEventBus.emit('group:deleted', group) } catch {}
}

export function reorderGroups(groupIds: string[]): void {
  const groups = getCollection('groups')
  groupIds.forEach((id, order) => {
    const g = groups.find((g) => g.id === id)
    if (g) g.order = order
  })
  setCollection('groups', groups)
  try { pluginEventBus.emit('group:reordered', groupIds) } catch {}
}

// ====== 容器操作 ======

export function listContainers(): Container[] {
  return getCollection('containers').sort((a, b) => a.order - b.order)
}

export function createContainer(data: Omit<Container, 'id'>): Container {
  const containers = getCollection('containers')
  const container: Container = { ...data, type: data.type ?? 'sessionbox', id: randomUUID() }
  containers.push(container)
  setCollection('containers', containers)
  try { pluginEventBus.emit('container:created', container) } catch {}
  return container
}

export function updateContainer(id: string, data: Partial<Omit<Container, 'id'>>): void {
  const containers = getCollection('containers')
  const idx = containers.findIndex((c) => c.id === id)
  if (idx === -1) throw new Error(`容器 ${id} 不存在`)
  containers[idx] = { ...containers[idx], ...data }
  setCollection('containers', containers)
  try { pluginEventBus.emit('container:updated', { id, ...data }) } catch {}
}

export function deleteContainer(id: string): void {
  const containers = getCollection('containers').filter((c) => c.id !== id)
  setCollection('containers', containers)
  try { pluginEventBus.emit('container:deleted', id) } catch {}
}

export function reorderContainers(containerIds: string[]): void {
  const containers = getCollection('containers')
  containerIds.forEach((id, order) => {
    const c = containers.find((c) => c.id === id)
    if (c) c.order = order
  })
  setCollection('containers', containers)
  try { pluginEventBus.emit('container:reordered', containerIds) } catch {}
}

// ====== 页面操作 ======

export function listPages(): Page[] {
  return getCollection('pages')
}

export function createPage(data: Omit<Page, 'id'>): Page {
  const pages = getCollection('pages')
  const page: Page = { ...data, id: randomUUID() }
  pages.push(page)
  setCollection('pages', pages)
  try { pluginEventBus.emit('page:created', page) } catch {}
  return page
}

export function updatePage(id: string, data: Partial<Omit<Page, 'id'>>): void {
  const pages = getCollection('pages')
  const idx = pages.findIndex(p => p.id === id)
  if (idx !== -1) {
    pages[idx] = { ...pages[idx], ...data }
    setCollection('pages', pages)
    try { pluginEventBus.emit('page:updated', { id, ...data }) } catch {}
  }
}

export function deletePage(id: string): void {
  const pages = getCollection('pages').filter(p => p.id !== id)
  setCollection('pages', pages)
  try { pluginEventBus.emit('page:deleted', id) } catch {}
}

export function reorderPages(pageIds: string[]): void {
  const pages = getCollection('pages')
  pageIds.forEach((id, order) => {
    const p = pages.find(p => p.id === id)
    if (p) p.order = order
  })
  setCollection('pages', pages)
  try { pluginEventBus.emit('page:reordered', pageIds) } catch {}
}

export function getPageById(id: string): Page | undefined {
  return getCollection('pages').find(p => p.id === id)
}

export function getPagesByGroup(groupId: string): Page[] {
  return getCollection('pages').filter(p => p.groupId === groupId)
}

export function getPagesByContainer(containerId: string): Page[] {
  return getCollection('pages').filter(p => p.containerId === containerId)
}

// ====== Page 数据迁移 ======

/** 将旧 Container 数据（含 groupId/defaultUrl）自动生成 Page */
export function migrateContainersToPages(): void {
  // 如果已有 pages 数据，跳过迁移
  if (store.has('pages')) {
    const existing = getCollection('pages')
    if (existing.length > 0) return
  }

  // 读取 containers 数据（可能含旧字段）
  const containers = store.get('containers', defaults.containers) as Array<Record<string, any>>
  const pages: Page[] = []

  for (const c of containers) {
    // 只有含 groupId 的旧格式 container 才需要迁移
    if (c.groupId && c.defaultUrl) {
      pages.push({
        id: randomUUID(),
        groupId: c.groupId,
        containerId: c.id === 'default' ? undefined : c.id,
        name: c.name || '未命名页面',
        icon: c.icon || '',
        url: c.defaultUrl || 'https://www.baidu.com',
        order: c.order ?? 0,
        proxyId: c.proxyId,
        userAgent: c.userAgent,
      })
    }
  }

  if (pages.length > 0) {
    setCollection('pages', pages)
    console.log(`[Migration] Generated ${pages.length} pages from containers`)
  }
}

/** 将 Tab 的 containerId 迁移为 pageId */
export function migrateTabContainerIdToPageId(): void {
  const tabs = store.get('tabs', defaults.tabs) as Array<Record<string, any>>
  const pages = getCollection('pages')
  let updated = false

  const newTabs = tabs.map(tab => {
    // 如果已经有 pageId，跳过
    if (tab.pageId) return tab
    // 如果有旧的 containerId，查找对应的 page
    if (tab.containerId) {
      const page = pages.find(p => p.containerId === tab.containerId)
      updated = true
      return { ...tab, pageId: page?.id ?? '' }
    }
    return tab
  })

  if (updated) {
    setCollection('tabs', newTabs as Tab[])
    console.log('[Migration] Updated tabs with pageId')
  }
}

// ====== 代理操作 ======

export function listProxies(): Proxy[] {
  return getCollection('proxies')
}

export function createProxy(data: Omit<Proxy, 'id'>): Proxy {
  const proxies = getCollection('proxies')
  const proxy: Proxy = { ...data, id: randomUUID() }
  proxies.push(proxy)
  setCollection('proxies', proxies)
  try { pluginEventBus.emit('proxy:created', proxy) } catch {}
  return proxy
}

export function updateProxy(id: string, data: Partial<Omit<Proxy, 'id'>>): void {
  const proxies = getCollection('proxies')
  const idx = proxies.findIndex((p) => p.id === id)
  if (idx === -1) throw new Error(`代理 ${id} 不存在`)
  proxies[idx] = { ...proxies[idx], ...data }
  setCollection('proxies', proxies)
  try { pluginEventBus.emit('proxy:updated', { id, ...data }) } catch {}
}

export function deleteProxy(id: string): void {
  // 清除所有引用该代理的容器和分组
  const containers = getCollection('containers').map((c) =>
    c.proxyId === id ? { ...c, proxyId: undefined } : c
  )
  setCollection('containers', containers)

  const groups = getCollection('groups').map((g) =>
    g.proxyId === id ? { ...g, proxyId: undefined } : g
  )
  setCollection('groups', groups)

  const proxies = getCollection('proxies').filter((p) => p.id !== id)
  setCollection('proxies', proxies)
  try { pluginEventBus.emit('proxy:deleted', id) } catch {}
}

// ====== 辅助查询 ======

export function getContainerById(id: string): Container | undefined {
  return getCollection('containers').find((c) => c.id === id)
}

// ====== 数据同步 upsert（保留传入 id，避免跨设备同步时重复创建） ======

export function upsertContainers(items: Container[]): { created: number; updated: number } {
  const containers = getCollection('containers')
  let created = 0
  let updated = 0
  for (const item of items) {
    const idx = containers.findIndex((c) => c.id === item.id)
    if (idx === -1) {
      containers.push(item)
      created++
    } else {
      containers[idx] = { ...containers[idx], ...item }
      updated++
    }
  }
  setCollection('containers', containers)
  return { created, updated }
}

export function upsertProxies(items: Proxy[]): { created: number; updated: number } {
  const proxies = getCollection('proxies')
  let created = 0
  let updated = 0
  for (const item of items) {
    const idx = proxies.findIndex((p) => p.id === item.id)
    if (idx === -1) {
      proxies.push(item)
      created++
    } else {
      proxies[idx] = { ...proxies[idx], ...item }
      updated++
    }
  }
  setCollection('proxies', proxies)
  return { created, updated }
}

export function getGroupById(id: string): Group | undefined {
  return getCollection('groups').find((g) => g.id === id)
}

export function getProxyById(id: string): Proxy | undefined {
  return getCollection('proxies').find((p) => p.id === id)
}

// electron-store 每次 get 都会同步读取整个文件。一次激活只使用同一份配置快照。
export function getTabProxyBinding(pageId: string, overrideId?: string) {
  const { pages = [], containers = defaults.containers, groups = [], proxies = [] } = store.store
  const page = pages.find(p => p.id === pageId)
  const override = overrideId && proxies.find(p => p.id === overrideId)
  if (override) return { page, proxy: override, isOverride: true }
  if (!page) return { page, proxy: undefined, isOverride: false }

  const containerId = page.containerId || 'default'
  const proxyId = page.proxyId
    ?? containers.find(c => c.id === containerId)?.proxyId
    ?? groups.find(g => g.id === page.groupId)?.proxyId
  const proxy = proxyId ? proxies.find(p => p.id === proxyId) : undefined
  return { page, proxy, isOverride: false }
}

// ====== Tab 操作 ======

export function getTabRestoreState() {
  const { tabs = [], pages = [], containers = [], restoreLastUrl = false } = store.store
  return {
    tabs: tabs.sort((a, b) => a.order - b.order),
    pagesById: new Map(pages.map(page => [page.id, page])),
    chromeContainerIds: new Set(containers.filter(c => c.type === 'chrome').map(c => c.id)),
    restoreLastUrl
  }
}

export function listTabs(): Tab[] {
  return getCollection('tabs').sort((a, b) => a.order - b.order)
}

export function createTab(data: Omit<Tab, 'id'>): Tab {
  const tabs = getCollection('tabs')
  const tab: Tab = { ...data, id: randomUUID() }
  tabs.push(tab)
  setCollection('tabs', tabs)
  return tab
}

export function updateTab(id: string, data: Partial<Omit<Tab, 'id'>>): void {
  const tabs = getCollection('tabs')
  const idx = tabs.findIndex((t) => t.id === id)
  if (idx === -1) return
  tabs[idx] = { ...tabs[idx], ...data }
  setCollection('tabs', tabs)
}

export function deleteTab(id: string): void {
  const tabs = getCollection('tabs').filter((t) => t.id !== id)
  setCollection('tabs', tabs)
}

export function reorderTabs(tabIds: string[]): void {
  const tabs = getCollection('tabs')
  const byId = new Map(tabs.map(tab => [tab.id, tab]))
  tabIds.forEach((id, order) => {
    const t = byId.get(id)
    if (t) t.order = order
  })
  setCollection('tabs', tabs)
}

export function saveTabs(tabs: Tab[]): void {
  setCollection('tabs', tabs)
}

// ====== 扩展操作 ======

export function listExtensions(): Extension[] {
  return getCollection('extensions')
}

export function createExtension(data: Omit<Extension, 'id'>): Extension {
  const extensions = getCollection('extensions')
  const extension: Extension = { ...data, id: randomUUID() }
  extensions.push(extension)
  setCollection('extensions', extensions)
  return extension
}

export function updateExtension(id: string, data: Partial<Omit<Extension, 'id'>>): void {
  const extensions = getCollection('extensions')
  const idx = extensions.findIndex((e) => e.id === id)
  if (idx === -1) throw new Error(`扩展 ${id} 不存在`)
  extensions[idx] = { ...extensions[idx], ...data }
  setCollection('extensions', extensions)
}

export function deleteExtension(id: string): void {
  const extensions = getCollection('extensions').filter((e) => e.id !== id)
  setCollection('extensions', extensions)
  // 从所有容器的扩展列表中移除
  const containerExtensions = getCollection('containerExtensions')
  for (const containerId in containerExtensions) {
    containerExtensions[containerId] = containerExtensions[containerId].filter((eid) => eid !== id)
  }
  setCollection('containerExtensions', containerExtensions)
}

export function getContainerExtensions(containerId: string): string[] {
  const containerExtensions = getCollection('containerExtensions')
  return containerExtensions[containerId] || []
}

export function setContainerExtensions(containerId: string, extensionIds: string[]): void {
  const containerExtensions = getCollection('containerExtensions')
  containerExtensions[containerId] = extensionIds
  setCollection('containerExtensions', containerExtensions)
}

export function addExtensionToContainer(containerId: string, extensionId: string): void {
  const containerExtensions = getCollection('containerExtensions')
  if (!containerExtensions[containerId]) {
    containerExtensions[containerId] = []
  }
  if (!containerExtensions[containerId].includes(extensionId)) {
    containerExtensions[containerId].push(extensionId)
    setCollection('containerExtensions', containerExtensions)
  }
}

export function removeExtensionFromContainer(containerId: string, extensionId: string): void {
  const containerExtensions = getCollection('containerExtensions')
  if (containerExtensions[containerId]) {
    containerExtensions[containerId] = containerExtensions[containerId].filter((id) => id !== extensionId)
    setCollection('containerExtensions', containerExtensions)
  }
}

// ====== 窗口状态操作 ======

export function getWindowState(): WindowState {
  return store.get('windowState', defaults.windowState)
}

export function getDefaultWindowState(): WindowState {
  return { ...defaults.windowState }
}

export function setWindowState(state: WindowState): void {
  store.set('windowState', state)
}

// ====== 应用设置 ======

export function getTabFreezeMinutes(): number {
  return store.get('tabFreezeMinutes', 0)
}

export function setTabFreezeMinutes(minutes: number): void {
  store.set('tabFreezeMinutes', minutes)
}

export function getRestoreLastUrl(): boolean {
  return store.get('restoreLastUrl', false)
}

export function setRestoreLastUrl(enabled: boolean): void {
  store.set('restoreLastUrl', enabled)
}

/** 自定义插件目录（空字符串表示使用默认目录） */
export function getCustomPluginsDir(): string {
  return store.get('customPluginsDir', '')
}

export function setCustomPluginsDir(dir: string): void {
  store.set('customPluginsDir', dir)
}

export function getTabImplementation(): TabImplementation {
  const implementation = store.get('tabImplementation', 'webview')
  return implementation === 'browsercontent' ? 'browsercontent' : 'webview'
}

export function setTabImplementation(implementation: TabImplementation): void {
  store.set('tabImplementation', implementation)
}

export function getDefaultContainerId(): string {
  return store.get('defaultContainerId', 'default')
}

export function setDefaultContainerId(id: string): void {
  store.set('defaultContainerId', id)
}

export function getMinimizeOnClose(): boolean {
  return store.get('minimizeOnClose', true)
}

export function setMinimizeOnClose(enabled: boolean): void {
  store.set('minimizeOnClose', enabled)
}

export function getNativeThemeSource(): 'system' | 'light' | 'dark' {
  return store.get('nativeThemeSource', 'system')
}

export function setNativeThemeSource(source: 'system' | 'light' | 'dark'): void {
  store.set('nativeThemeSource', source)
}

// ====== MCP 设置 ======

export function getMcpEnabled(): boolean {
  return store.get('mcpEnabled', false)
}

export function setMcpEnabled(enabled: boolean): void {
  store.set('mcpEnabled', enabled)
}

export function getAskContainerOnOpen(): boolean {
  return store.get('askContainerOnOpen', false)
}

export function setAskContainerOnOpen(enabled: boolean): void {
  store.set('askContainerOnOpen', enabled)
}

export function getDefaultWorkspaceId(): string {
  return store.get('defaultWorkspaceId', defaults.defaultWorkspaceId)
}

export function setDefaultWorkspaceId(id: string): void {
  store.set('defaultWorkspaceId', id)
}

export interface SessionApiSettings { port: number; token: string }
export function getSessionApiSettings(): SessionApiSettings {
  return store.get('sessionApi', { port: 19100, token: '' })
}
export function setSessionApiSettings(settings: SessionApiSettings): void {
  const port = Math.max(1, Math.min(65535, Math.round(Number(settings.port) || 19100)))
  store.set('sessionApi', { port, token: String(settings.token || '') })
}

// ====== 快捷键绑定操作 ======

export function getShortcutBindings(): ShortcutBindingStore[] {
  return store.get('shortcuts', [])
}

export function setShortcutBindings(bindings: ShortcutBindingStore[]): void {
  store.set('shortcuts', bindings)
}

// ====== 默认静音网站操作 ======

export function getMutedSites(): string[] {
  return store.get('mutedSites', [])
}

export function setMutedSites(sites: string[]): void {
  store.set('mutedSites', sites)
}

export function addMutedSite(hostname: string): void {
  const sites = store.get('mutedSites', [])
  if (!sites.includes(hostname)) {
    sites.push(hostname)
    store.set('mutedSites', sites)
  }
}

export function removeMutedSite(hostname: string): void {
  const sites = store.get('mutedSites', []).filter((s) => s !== hostname)
  store.set('mutedSites', sites)
}

// ====== Split View ======

export function getSplitState(workspaceId: string): SplitLayoutData | null {
  const states = store.get('splitStates', defaults.splitStates)
  return states[workspaceId] ?? null
}

export function setSplitState(workspaceId: string, data: SplitLayoutData): void {
  const { workspaces, splitStates } = store.store
  // 切换工作区时迟到的保存请求不能重新写入已删除的布局。
  if (!workspaces.some(w => w.id === workspaceId)) return
  splitStates[workspaceId] = data
  store.set('splitStates', splitStates)
}

export function clearSplitState(workspaceId: string): void {
  const states = store.get('splitStates', defaults.splitStates)
  delete states[workspaceId]
  store.set('splitStates', states)
}

export function listSplitSchemes(): SavedSplitSchemeData[] {
  return store.get('splitSchemes', defaults.splitSchemes)
}

export function createSplitScheme(data: SavedSplitSchemeData): SavedSplitSchemeData {
  const schemes = store.get('splitSchemes', defaults.splitSchemes)
  schemes.push(data)
  store.set('splitSchemes', schemes)
  return data
}

export function deleteSplitScheme(id: string): void {
  const schemes = store.get('splitSchemes', defaults.splitSchemes)
  store.set('splitSchemes', schemes.filter((s) => s.id !== id))
}

// ====== Tray 窗口尺寸 ======

export function getTrayWindowSizes(): TrayWindowSizes {
  return store.get('trayWindowSizes', defaults.trayWindowSizes)
}

export function setTrayWindowSizes(sizes: TrayWindowSizes): void {
  store.set('trayWindowSizes', sizes)
}

export function updateTrayWindowSize(
  type: keyof TrayWindowSizes,
  size: { width: number; height: number }
): void {
  const sizes = getTrayWindowSizes()
  sizes[type] = size
  store.set('trayWindowSizes', sizes)
}

// ====== 任务栏窗口悬浮图标 ======

export function getFloatingBallStates(): FloatingBallState[] {
  return store.get('floatingBallStates', defaults.floatingBallStates)
}

export function setFloatingBallState(state: FloatingBallState): void {
  const states = getFloatingBallStates().filter(item => item.id !== state.id)
  states.push(state)
  store.set('floatingBallStates', states)
}

export function removeFloatingBallState(id: string): void {
  store.set('floatingBallStates', getFloatingBallStates().filter(item => item.id !== id))
}

// ====== 更新源操作 ======

export function listUpdateSources(): UpdateSource[] {
  return store.get('updateSources', defaults.updateSources)
}

export function getActiveUpdateSourceId(): string {
  return store.get('activeUpdateSourceId', defaults.activeUpdateSourceId)
}

export function getActiveUpdateSource(): UpdateSource | undefined {
  const sources = listUpdateSources()
  const activeId = getActiveUpdateSourceId()
  return sources.find((s) => s.id === activeId)
}

export function setActiveUpdateSourceId(id: string): void {
  const sources = listUpdateSources()
  if (!sources.find((s) => s.id === id)) {
    throw new Error(`更新源 ${id} 不存在`)
  }
  store.set('activeUpdateSourceId', id)
}

export function addUpdateSource(source: UpdateSource): void {
  const sources = listUpdateSources()
  if (sources.find((s) => s.id === source.id)) {
    throw new Error(`更新源 ${source.id} 已存在`)
  }
  sources.push(source)
  store.set('updateSources', sources)
}

export function removeUpdateSource(id: string): void {
  // 不允许删除默认 GitHub 源
  if (id === 'github') return
  const sources = listUpdateSources().filter((s) => s.id !== id)
  store.set('updateSources', sources)
  // 如果删除的是当前激活源，切回 GitHub
  if (getActiveUpdateSourceId() === id) {
    store.set('activeUpdateSourceId', 'github')
  }
}

export function updateUpdateSource(id: string, data: Partial<Omit<UpdateSource, 'id'>>): void {
  const sources = listUpdateSources()
  const idx = sources.findIndex((s) => s.id === id)
  if (idx === -1) throw new Error(`更新源 ${id} 不存在`)
  sources[idx] = { ...sources[idx], ...data }
  store.set('updateSources', sources)
}

// ====== 嗅探器域名规则 ======

export function getSnifferDomains(): string[] {
  return store.get('snifferDomains', defaults.snifferDomains)
}

export function addSnifferDomain(domain: string): void {
  const domains = getSnifferDomains()
  if (!domains.includes(domain)) {
    domains.push(domain)
    store.set('snifferDomains', domains)
  }
}

export function removeSnifferDomain(domain: string): void {
  const domains = getSnifferDomains().filter(d => d !== domain)
  store.set('snifferDomains', domains)
}

// ====== 搜索引擎操作 ======

export function listSearchEngines(): SearchEngine[] {
  return getCollection('searchEngines')
}

export function setSearchEngines(engines: SearchEngine[]): void {
  setCollection('searchEngines', engines)
}

export function getDefaultSearchEngineId(): string {
  return store.get('defaultSearchEngineId', defaults.defaultSearchEngineId)
}

export function setDefaultSearchEngineId(id: string): void {
  store.set('defaultSearchEngineId', id)
}

// ====== 缩放偏好 ======

export function getZoomPreference(pageId: string): number | undefined {
  const prefs = store.get('zoomPreferences', {})
  return prefs[pageId]
}

export function setZoomPreference(pageId: string, level: number): void {
  const prefs = store.get('zoomPreferences', {})
  if (level === 0) {
    delete prefs[pageId]
  } else {
    prefs[pageId] = level
  }
  store.set('zoomPreferences', prefs)
}

// ===== AI Provider CRUD =====

export function listAIProviders(): AIProviderStore[] {
  return store.get('aiProviders', [])
}

export function getAIProvider(id: string): AIProviderStore | undefined {
  return store.get('aiProviders', []).find((p) => p.id === id)
}

export function createAIProvider(data: Omit<AIProviderStore, 'id' | 'createdAt'>): AIProviderStore {
  const providers = store.get('aiProviders', [])
  const provider: AIProviderStore = {
    ...data,
    id: randomUUID(),
    createdAt: Date.now(),
  }
  providers.push(provider)
  store.set('aiProviders', providers)
  return provider
}

export function updateAIProvider(id: string, updates: Partial<AIProviderStore>): AIProviderStore | undefined {
  const providers = store.get('aiProviders', [])
  const index = providers.findIndex((p) => p.id === id)
  if (index === -1) return undefined
  providers[index] = { ...providers[index], ...updates }
  store.set('aiProviders', providers)
  return providers[index]
}

export function deleteAIProvider(id: string): boolean {
  const providers = store.get('aiProviders', [])
  const index = providers.findIndex((p) => p.id === id)
  if (index === -1) return false
  providers.splice(index, 1)
  store.set('aiProviders', providers)
  return true
}

// ====== 工作流文件夹操作 ======
// 已迁移至 workflow-store.ts
