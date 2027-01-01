import { isGoogleAuthUrl } from '../../shared/google-login'
import type { ExternalAuthBrowser } from '../../shared/models'
import { defineStore } from 'pinia'
import { ref, computed, watch, nextTick } from 'vue'
import { type Ref, type ComputedRef } from 'vue'
import type { Tab, NavState } from '../types'
import { useContainerStore } from './container'
import { usePageStore } from './page'
import { useSnifferStore } from './sniffer'
import { useWorkspaceStore } from './workspace'
import { useHistoryStore } from './history'

const api = window.api

export type TabLayout = 'horizontal' | 'vertical'
export type TabGroupMode = 'none' | 'group' | 'account' | 'site'

const TAB_LAYOUT_KEY = 'sessionbox-tab-layout'
const BOOKMARK_BAR_KEY = 'sessionbox-bookmark-bar-visible'
const TAB_PAGE_LABEL_KEY = 'sessionbox-tab-page-label-visible'
const TAB_ICON_ONLY_KEY = 'sessionbox-tab-icon-only'
const TAB_GROUP_KEY = 'sessionbox-tab-group-mode'
const ACTIVE_TAB_KEY = 'sessionbox-active-tab-id'
const MAX_RECENTLY_CLOSED = 20

// 关闭动画时长（ms）：closingTabIds 标记后等待 CSS 收起完成再真正关闭
const TAB_CLOSE_ANIM_MS = 150

// ====== 类型 ======

export interface TabProxyInfo {
  enabled: boolean
  applied?: boolean
  name?: string
  ip?: string
  text?: string
  error?: string
  status?: 'idle' | 'checking' | 'success' | 'error'
  proxyMode?: 'global' | 'custom' | 'pac_url'
  proxyId?: string
  isOverride?: boolean
}

interface ClosedTabSnapshot {
  pageId: string
  title: string
  url: string
  order: number
}

type GroupedTab = Tab & { groupName: string; groupColor?: string; isGroupStart: boolean }

// ====== Store 上下文接口 ======

interface GoogleLoginState {
  chromeHandoff?: boolean
  prompted: boolean
  dismissed: boolean
  pendingBrowser: ExternalAuthBrowser | null
  syncing: ExternalAuthBrowser | null
}

interface TabStoreContext {
  tabs: Ref<Tab[]>
  tabsById: ComputedRef<Map<string, Tab>>
  activeTabId: Ref<string | null>
  tabGroupFilterId: Ref<string | null>
  navStates: Ref<Map<string, NavState>>
  googleLogins: Ref<Map<string, GoogleLoginState>>
  favicons: Ref<Map<string, string>>
  faviconVersions: Ref<Map<string, number>>
  frozenTabIds: Ref<Set<string>>
  closingTabIds: Ref<Set<string>>
  proxyInfos: Ref<Map<string, TabProxyInfo>>
  mutedSites: Ref<string[]>
  zoomLevels: Ref<Map<string, number>>
  pendingExternalUrl: Ref<string | null>
  recentlyClosedTabs: Ref<ClosedTabSnapshot[]>
  sortedTabs: ComputedRef<Tab[]>
  workspaceTabs: ComputedRef<Tab[]>
  listenersReady: { value: boolean }
  restoreReady: { value: boolean }
}

// ====== 纯辅助函数（不依赖 store 状态） ======

function loadTabGroupMode(): TabGroupMode {
  const stored = localStorage.getItem(TAB_GROUP_KEY)
  if (stored === 'true') return 'group'
  if (stored === 'group' || stored === 'account' || stored === 'site') return stored
  return 'none'
}

function getWorkspacePageIds(): Set<string> {
  const pageStore = usePageStore()
  const containerStore = useContainerStore()
  const workspaceStore = useWorkspaceStore()
  const activeId = workspaceStore.activeWorkspaceId
  return new Set(
    pageStore.pages
      .filter((p) => {
        const group = containerStore.getGroup(p.groupId)
        return (group?.workspaceId || '__default__') === activeId
      })
      .map((p) => p.id)
  )
}

function findPageInActiveWorkspace(): string | null {
  const pageStore = usePageStore()
  const containerStore = useContainerStore()
  const workspaceStore = useWorkspaceStore()
  const activeId = workspaceStore.activeWorkspaceId
  const page = pageStore.pages.find((p) => {
    if (p.containerId && containerStore.getContainer(p.containerId)?.type === 'chrome') return false
    const group = containerStore.getGroup(p.groupId)
    return (group?.workspaceId || '__default__') === activeId
  })
  return page?.id ?? null
}

function cleanupTabState(
  tabId: string,
  ctx: TabStoreContext
) {
  ctx.tabs.value = ctx.tabs.value.filter((t) => t.id !== tabId)
  ctx.navStates.value.delete(tabId)
  ctx.googleLogins.value.delete(tabId)
  ctx.favicons.value.delete(tabId)
  ctx.proxyInfos.value.delete(tabId)
  ctx.zoomLevels.value.delete(tabId)
  ctx.frozenTabIds.value.delete(tabId)
  useSnifferStore().onTabClosed(tabId)
  ctx.closingTabIds.value.delete(tabId)
}

// ====== 分组构建 ======

// 常见二级公共后缀：命中时公共后缀占两段（bbc.co.uk -> bbc）
const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.tw', 'com.hk', 'com.au', 'net.au', 'co.nz',
  'co.jp', 'or.jp', 'ne.jp', 'co.kr',
  'com.br', 'com.mx', 'com.ar', 'co.in'
])

/**
 * 提取站点名作为分组显示：取注册域去掉公共后缀，子域名并入同一组
 * www.douyin.com / mail.google.com / bbc.co.uk -> douyin / google / bbc；IP/localhost 原样保留
 */
function getSiteGroupName(url: string): string {
  let host: string
  try {
    host = url ? new URL(url).hostname : ''
  } catch {
    host = url
  }
  if (!host) return '其他'
  host = host.replace(/\.$/, '')
  // IP 或单段主机名（localhost 等）不是域名，原样返回
  if (/^\d+(\.\d+){3}$/.test(host) || !host.includes('.')) return host
  const parts = host.split('.')
  const suffixLen = SECOND_LEVEL_SUFFIXES.has(parts.slice(-2).join('.')) && parts.length >= 3 ? 2 : 1
  if (parts.length <= suffixLen) return host
  return parts[parts.length - suffixLen - 1] || host
}

function resolveGroupInfo(
  tab: Tab,
  mode: TabGroupMode
): { key: string; name: string; color?: string } {
  const containerStore = useContainerStore()
  const pageStore = usePageStore()
  if (mode === 'site') {
    const name = getSiteGroupName(tab.url)
    return { key: name, name }
  }
  const page = pageStore.getPage(tab.pageId)
  if (mode === 'account') {
    const key = page?.containerId || '__default__'
    const container = page?.containerId ? containerStore.getContainer(page.containerId) : undefined
    return { key, name: container?.name ?? '默认容器' }
  }
  const group = containerStore.getGroup(page?.groupId ?? '')
  return { key: group?.id ?? '__ungrouped__', name: group?.name ?? '未分组', color: group?.color }
}

function buildGroupedTabs(tabs: Tab[], mode: TabGroupMode): GroupedTab[] {
  const pageStore = usePageStore()

  const groupMap = new Map<string, { name: string; color?: string; tabs: Tab[] }>()
  const internalTabs: GroupedTab[] = []

  for (const tab of tabs) {
    if (mode !== 'site' && !pageStore.getPage(tab.pageId)) {
      internalTabs.push({ ...tab, groupName: '', groupColor: undefined, isGroupStart: false })
      continue
    }

    const { key, name, color } = resolveGroupInfo(tab, mode)
    if (!groupMap.has(key)) groupMap.set(key, { name, color, tabs: [] })
    groupMap.get(key)!.tabs.push(tab)
  }

  const sortedGroups = [...groupMap.entries()].sort((a, b) => {
    const orderA = a[1].tabs[0]?.order ?? 0
    const orderB = b[1].tabs[0]?.order ?? 0
    return orderA - orderB
  })

  const result: GroupedTab[] = []
  for (const [, group] of sortedGroups) {
    group.tabs.forEach((tab, i) => {
      result.push({ ...tab, groupName: group.name, groupColor: group.color, isGroupStart: i === 0 })
    })
  }
  result.push(...internalTabs)
  return result
}

function buildGroupedTabsNoInternal(tabs: Tab[], mode: TabGroupMode): GroupedTab[] {
  const pageStore = usePageStore()

  const groupMap = new Map<string, { name: string; color?: string; tabs: Tab[] }>()
  for (const tab of tabs) {
    if (mode !== 'site' && !pageStore.getPage(tab.pageId)) continue

    const { key, name, color } = resolveGroupInfo(tab, mode)
    if (!groupMap.has(key)) groupMap.set(key, { name, color, tabs: [] })
    groupMap.get(key)!.tabs.push(tab)
  }

  const sortedGroups = [...groupMap.entries()].sort((a, b) => {
    const orderA = a[1].tabs[0]?.order ?? 0
    const orderB = b[1].tabs[0]?.order ?? 0
    return orderA - orderB
  })

  const result: GroupedTab[] = []
  for (const [, group] of sortedGroups) {
    group.tabs.forEach((tab, i) => {
      result.push({ ...tab, groupName: group.name, groupColor: group.color, isGroupStart: i === 0 })
    })
  }
  return result
}

// ====== 分离出的 Actions（接收 ctx 参数） ======

async function activateCreatedTab(
  ctx: TabStoreContext,
  tab: Tab,
  targetPaneId?: string | null
) {
  const tabId = tab.id
  if (tab.opensInChrome) return api.tab.switch(tabId)
  const { useSplitStore } = await import('./split')
  const splitStore = useSplitStore()
  if (splitStore.isSplitActive) {
    splitStore.handleTabCreated(tabId, targetPaneId)
    return
  }
  await switchTab(ctx, tabId)
}

async function createTabAction(
  ctx: TabStoreContext,
  pageId: string,
  targetPaneId?: string | null
) {
  const tab = await api.tab.create(pageId)
  await activateCreatedTab(ctx, tab, targetPaneId)
  return tab
}

async function createTabForSiteAction(
  ctx: TabStoreContext,
  url: string,
  pageId?: string,
  targetPaneId?: string | null
) {
  if (url === 'session://recordings') url = 'sessionbox://recordings'
  const isInternalPage = url.startsWith('sessionbox://')
  const resolvedPageId = isInternalPage ? null : (pageId || findPageInActiveWorkspace())
  const tab = await api.tab.create(resolvedPageId, url)
  if (isInternalPage) {
    const existingIndex = ctx.tabs.value.findIndex((item) => item.id === tab.id)
    if (existingIndex !== -1) ctx.tabs.value[existingIndex] = tab
  }
  await nextTick()
  await activateCreatedTab(ctx, tab, targetPaneId)
  return tab
}

async function createTabWithUrlAction(
  ctx: TabStoreContext,
  pageId: string,
  url: string,
  targetPaneId?: string | null,
  lastNonAuthUrl?: string
) {
  const tab = await api.tab.create(pageId, url, undefined, undefined, lastNonAuthUrl)
  await activateCreatedTab(ctx, tab, targetPaneId)
  return tab
}

// pageId 传 null 且 containerId 传空串 → 主进程按无页面模式走默认 partition（不挂任何账号容器的 session）
async function createTabInDefaultSessionAction(
  ctx: TabStoreContext,
  url: string,
  targetPaneId?: string | null
) {
  const tab = await api.tab.create(null, url, '', useWorkspaceStore().activeWorkspaceId)
  await nextTick()
  await activateCreatedTab(ctx, tab, targetPaneId)
  return tab
}

async function activateNextTabAfterClose(
  ctx: TabStoreContext,
   
  splitStore: any,
  nextWorkspaceTabId: string | null
) {
  if (splitStore.isSplitActive) {
    const nextSplitTabId = splitStore.focusedPane?.activeTabId
      ?? splitStore.activePanes.find((pane: { activeTabId: string }) => pane.activeTabId)?.activeTabId
      ?? null

    if (nextSplitTabId && ctx.workspaceTabs.value.some((t) => t.id === nextSplitTabId)) {
      await switchTab(ctx, nextSplitTabId)
    } else {
      ctx.activeTabId.value = null
      await api.tab.switch('')
    }
    return
  }

  const next = ctx.workspaceTabs.value.find(t => !t.opensInChrome && t.id === nextWorkspaceTabId)
    ?? ctx.workspaceTabs.value.find(t => !t.opensInChrome)
  if (next) {
    await switchTab(ctx, next.id)
  } else {
    ctx.activeTabId.value = null
    await api.tab.switch('')
  }
}

// 防重入：同一标签的关闭流程不允许并发（快速双击关闭按钮）
const closingInFlight = new Set<string>()

async function closeTabAction(ctx: TabStoreContext, tabId: string) {
  if (closingInFlight.has(tabId)) return
  closingInFlight.add(tabId)
  try {
    // 未被批量预标记 → 单个关闭：先标记让 CSS 开始收起，等动画走完再执行真正的关闭
    if (!ctx.closingTabIds.value.has(tabId)) {
      ctx.closingTabIds.value.add(tabId)
      await new Promise((resolve) => setTimeout(resolve, TAB_CLOSE_ANIM_MS))
    }
    const closingTab = ctx.tabsById.value.get(tabId as string)
    if (closingTab && closingTab.pageId && !closingTab.url?.startsWith('sessionbox://')) {
      ctx.recentlyClosedTabs.value.unshift({
        pageId: closingTab.pageId,
        title: closingTab.title,
        url: closingTab.url,
        order: closingTab.order
      })
      if (ctx.recentlyClosedTabs.value.length > MAX_RECENTLY_CLOSED) {
        ctx.recentlyClosedTabs.value.pop()
      }
    }

    const closingActive = ctx.activeTabId.value === tabId
    const currentWorkspaceTabs = ctx.workspaceTabs.value
    const currentIndex = currentWorkspaceTabs.findIndex((t) => t.id === tabId)
    const nextWorkspaceTabId = currentIndex === -1
      ? null
      : currentWorkspaceTabs[currentIndex + 1]?.id ?? currentWorkspaceTabs[currentIndex - 1]?.id ?? null

    await api.tab.close(tabId)
    cleanupTabState(tabId, ctx)

    const { useSplitStore } = await import('./split')
    const splitStore = useSplitStore()
    splitStore.handleTabClosed(tabId)

    if (closingActive) {
      await activateNextTabAfterClose(ctx, splitStore, nextWorkspaceTabId)
    }
  } finally {
    closingInFlight.delete(tabId)
  }
}

// 批量关闭：依次调用 closeTabAction，跳过已固定的标签页
async function closeTabsSequentially(ctx: TabStoreContext, tabIds: string[]) {
  // 先标记全部目标：所有标签同时开始收起动画，避免逐个 150ms 串行
  for (const id of [...tabIds]) {
    if (ctx.tabs.value.some((t) => t.id === id)) {
      ctx.closingTabIds.value.add(id)
    }
  }
  await new Promise((resolve) => setTimeout(resolve, TAB_CLOSE_ANIM_MS))
  // 复制一份 id 列表，避免关闭过程中 reactive 数组变化影响迭代
  for (const id of [...tabIds]) {
    if (ctx.tabs.value.some((t) => t.id === id)) {
      await closeTabAction(ctx, id)
    }
  }
}

// 关闭其他标签页（保留当前标签页，跳过固定标签页）
async function closeOtherTabsAction(ctx: TabStoreContext, keepTabId: string) {
  const targets = ctx.workspaceTabs.value
    .filter((t) => t.id !== keepTabId && !t.pinned)
    .map((t) => t.id)
  await closeTabsSequentially(ctx, targets)
}

// 关闭左侧标签页（跳过固定标签页）
async function closeLeftTabsAction(ctx: TabStoreContext, anchorTabId: string) {
  const currentTabs = ctx.workspaceTabs.value
  const idx = currentTabs.findIndex((t) => t.id === anchorTabId)
  if (idx <= 0) return
  const targets = currentTabs
    .slice(0, idx)
    .filter((t) => !t.pinned)
    .map((t) => t.id)
  await closeTabsSequentially(ctx, targets)
}

// 关闭右侧标签页（跳过固定标签页）
async function closeRightTabsAction(ctx: TabStoreContext, anchorTabId: string) {
  const currentTabs = ctx.workspaceTabs.value
  const idx = currentTabs.findIndex((t) => t.id === anchorTabId)
  if (idx === -1) return
  const targets = currentTabs
    .slice(idx + 1)
    .filter((t) => !t.pinned)
    .map((t) => t.id)
  await closeTabsSequentially(ctx, targets)
}

async function switchTab(ctx: TabStoreContext, tabId: string) {
  if (ctx.tabsById.value.get(tabId)?.opensInChrome) return api.tab.switch(tabId)
  const { useSplitStore } = await import('./split')
  const splitStore = useSplitStore()
  if (splitStore.isSplitActive) {
    splitStore.handleTabClick(tabId)
    return
  }
  ctx.activeTabId.value = tabId
  await api.tab.switch(tabId)
  fetchZoomLevelAction(ctx, tabId)
}

async function updateTabAction(ctx: TabStoreContext, tabId: string, data: Partial<Omit<Tab, 'id'>>) {
  await api.tab.update(tabId, data)
  const idx = ctx.tabs.value.findIndex((t) => t.id === tabId)
  if (idx !== -1) ctx.tabs.value[idx] = { ...ctx.tabs.value[idx], ...data }
}

async function navigateAction(ctx: TabStoreContext, tabId: string, url: string) {
  if (url === 'session://recordings') {
    await createTabForSiteAction(ctx, url)
    return
  }
  if (url.startsWith('sessionbox://')) {
    await updateTabAction(ctx, tabId, { url })
    return
  }
  await api.tab.navigate(tabId, url)
}

async function openInternalPageAction(ctx: TabStoreContext, path: string) {
  // 主进程按内部 URL 复用已有标签，避免覆盖当前网页。
  await createTabForSiteAction(ctx, `sessionbox://${path}`)
}

async function zoomInAction(ctx: TabStoreContext, tabId: string) {
  await api.tab.zoomIn(tabId)
  await fetchZoomLevelAction(ctx, tabId)
}

async function zoomOutAction(ctx: TabStoreContext, tabId: string) {
  await api.tab.zoomOut(tabId)
  await fetchZoomLevelAction(ctx, tabId)
}

async function zoomResetAction(ctx: TabStoreContext, tabId: string) {
  await api.tab.zoomReset(tabId)
  await fetchZoomLevelAction(ctx, tabId)
}

async function fetchZoomLevelAction(ctx: TabStoreContext, tabId: string) {
  const level = await api.tab.getZoomLevel(tabId)
  if (ctx.tabsById.value.has(tabId)) ctx.zoomLevels.value.set(tabId, level)
}

async function toggleMuteAction(ctx: TabStoreContext, tabId: string) {
  const tab = ctx.tabsById.value.get(tabId as string)
  if (!tab) return
  const muted = !tab.muted
  tab.muted = muted
  await api.tab.setMuted(tabId, muted)
}

async function togglePinAction(ctx: TabStoreContext, tabId: string) {
  const tab = ctx.tabsById.value.get(tabId as string)
  if (!tab) return
  await updateTabAction(ctx, tabId, { pinned: !tab.pinned })
}

async function restoreTabAction(ctx: TabStoreContext): Promise<boolean> {
  if (ctx.recentlyClosedTabs.value.length === 0) return false
  const snapshot = ctx.recentlyClosedTabs.value.shift()!
  const page = usePageStore().getPage(snapshot.pageId)
  if (!page) return false
  await createTabAction(ctx, snapshot.pageId)
  return true
}

async function openExternalUrlInContainerAction(
  ctx: TabStoreContext,
  url: string,
  containerId: string,
  workspaceId?: string
) {
  const workspaceStore = useWorkspaceStore()
  const containerStore = useContainerStore()
  const targetWorkspaceId = workspaceId === '__active__' || !workspaceId
    ? workspaceStore.activeWorkspaceId
    : workspaceId

  if (targetWorkspaceId !== workspaceStore.activeWorkspaceId) {
    workspaceStore.activate(targetWorkspaceId)
    await nextTick()
  }

  const resolvedContainerId = containerId || containerStore.defaultContainerId
  const tab = await api.tab.create(null, url, resolvedContainerId, targetWorkspaceId)
  await nextTick()
  await activateCreatedTab(ctx, tab)
}

async function createExtensionTabAction(
  ctx: TabStoreContext,
  url: string,
  containerId: string,
  active: boolean
) {
  const workspaceId = useWorkspaceStore().activeWorkspaceId
  const tab = await api.tab.create(null, url, containerId, workspaceId)
  await nextTick()
  if (active) await activateCreatedTab(ctx, tab)
  return tab
}

// ====== IPC 事件注册 ======

function registerLifecycleListeners(ctx: TabStoreContext) {
  api.on('extension:tab:create', async (request: unknown) => {
    const { requestId, url, containerId, active } = request as {
      requestId?: string
      url?: string
      containerId?: string
      active?: boolean
    }
    if (!requestId || !url) return
    try {
      const tab = await createExtensionTabAction(ctx, url, containerId || '', active !== false)
      await api.extension.completeTabCreate(requestId, { tabId: tab.id })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[TabStore] failed to create extension tab', { requestId, url, message })
      await api.extension.completeTabCreate(requestId, { error: message })
    }
  })

  api.on('tab:created', (tab: unknown) => {
    const nextTab = tab as Tab
    if (!ctx.tabs.value.some((item) => item.id === nextTab.id)) {
      ctx.tabs.value.push(nextTab)
      if (nextTab.muted) api.tab.setMuted(nextTab.id, true)
    }
  })

  api.on('tab:removed', async (tabId: unknown) => {
    const id = tabId as string
    const wasActive = ctx.activeTabId.value === id
    const currentWorkspaceTabs = ctx.workspaceTabs.value
    const currentIndex = currentWorkspaceTabs.findIndex((t) => t.id === id)
    const nextWorkspaceTabId = currentIndex === -1
      ? null
      : currentWorkspaceTabs[currentIndex + 1]?.id ?? currentWorkspaceTabs[currentIndex - 1]?.id ?? null

    cleanupTabState(id, ctx)

    const { useSplitStore } = await import('./split')
    const splitStore = useSplitStore()
    splitStore.handleTabClosed(id)

    if (wasActive) {
      await activateNextTabAfterClose(ctx, splitStore, nextWorkspaceTabId)
    }
  })

  api.on('tab:activated', (tabId: unknown) => {
    ctx.activeTabId.value = tabId as string
    fetchZoomLevelAction(ctx, tabId as string)
  })

  api.on('tab:focused', (tabId: unknown) => {
    ctx.activeTabId.value = tabId as string
  })
}

function registerMetadataListeners(ctx: TabStoreContext) {
  function updateGoogleLogin(tabId: string, active: boolean) {
    const logins = ctx.googleLogins.value
    if (!active) {
      logins.delete(tabId)
    } else if (!logins.has(tabId)) {
      logins.set(tabId, { prompted: false, dismissed: false, pendingBrowser: null, syncing: null })
    }
  }

  api.on('tab:chrome-login', (tabId: unknown) => {
    if (typeof tabId !== 'string' || !ctx.tabsById.value.has(tabId)) return
    ctx.googleLogins.value.set(tabId, {
      chromeHandoff: true, prompted: false, dismissed: false, pendingBrowser: null, syncing: null
    })
  })

  api.on('tab:google-login-window', (tabId: unknown, open: unknown) => {
    const tab = ctx.tabsById.value.get(tabId as string)
    if (tab) updateGoogleLogin(tab.id, open === true || isGoogleAuthUrl(tab.url))
  })

  api.on('tab:set-group-filter', (groupId: unknown) => {
    ctx.tabGroupFilterId.value = groupId as string | null
  })

  api.on('tab:title-updated', (tabId: unknown, title: unknown) => {
    const t = ctx.tabsById.value.get(tabId as string)
    if (t) {
      t.title = title as string
      api.tab.update(tabId as string, { title: title as string })
      useHistoryStore().updateTitle(t.url, title as string)
    }
  })

  api.on('tab:url-updated', (tabId: unknown, url: unknown) => {
    const t = ctx.tabsById.value.get(tabId as string)
    if (t) {
      t.url = url as string
      if (!ctx.googleLogins.value.get(t.id)?.chromeHandoff) updateGoogleLogin(t.id, isGoogleAuthUrl(t.url))
      api.tab.update(tabId as string, { url: url as string })
      useHistoryStore().addHistory(url as string, t.title)
    }
  })

  api.on('tab:nav-state', (tabId: unknown, state: unknown) => {
    if (!ctx.tabsById.value.has(tabId as string)) return
    ctx.navStates.value.set(tabId as string, state as NavState)
  })

  api.on('tab:proxy-info', (tabId: unknown, info: unknown) => {
    const id = tabId as string
    if (!info) { ctx.proxyInfos.value.delete(id); return }
    if (!ctx.tabsById.value.has(id)) return
    ctx.proxyInfos.value.set(id, info as TabProxyInfo)
  })

  api.on('tab:favicon-updated', (tabId: unknown, url: unknown) => {
    if (!ctx.tabsById.value.has(tabId as string)) return
    const faviconUrl = url as string
    ctx.favicons.value.set(tabId as string, faviconUrl)
    if (faviconUrl.startsWith('site-icon://')) {
      const domain = faviconUrl.replace('site-icon://', '').split('?')[0]
      const versions = ctx.faviconVersions.value
      const cur = versions.get(domain) || 0
      versions.delete(domain)
      versions.set(domain, cur + 1)
      if (versions.size > 512) versions.delete(versions.keys().next().value!)
    }
  })
}

async function handleTabOpenUrl(
  ctx: TabStoreContext,
  pageId: unknown,
  url: unknown,
  lastNonAuthUrl: unknown
) {
  await createTabWithUrlAction(
    ctx,
    pageId as string,
    url as string,
    undefined,
    typeof lastNonAuthUrl === 'string' ? lastNonAuthUrl : undefined
  )
}

function registerExternalEventListeners(ctx: TabStoreContext) {
  api.on('tab:open-url', async (pageId: unknown, url: unknown, lastNonAuthUrl: unknown) => {
    await handleTabOpenUrl(ctx, pageId, url, lastNonAuthUrl)
  })

  api.on('tab:frozen', (tabId: unknown, frozen: unknown) => {
    const id = tabId as string
    if (!ctx.tabsById.value.has(id)) return
    if (frozen) { ctx.frozenTabIds.value.add(id) } else { ctx.frozenTabIds.value.delete(id) }
  })

  api.on('tab:auto-muted', (tabId: unknown) => {
    const t = ctx.tabs.value.find((t) => t.id === (tabId as string))
    if (t) t.muted = true
  })

  api.on('open-page', async (pageId: unknown) => {
    const id = pageId as string
    const pageTabs = ctx.sortedTabs.value.filter((t) => t.pageId === id)
    if (pageTabs.length > 0) {
      await switchTab(ctx, pageTabs[pageTabs.length - 1].id)
    } else {
      await createTabAction(ctx, id)
    }
  })

  api.on('tray:openInApp', async (pageId: unknown) => {
    const id = pageId as string
    const existingTab = ctx.sortedTabs.value.find(t => t.pageId === id)
    if (existingTab) {
      await switchTab(ctx, existingTab.id)
    } else {
      await createTabAction(ctx, id)
    }
  })

  api.on('open-external-url', async (url: unknown) => {
    const externalUrl = url as string
    const containerStore = useContainerStore()
    if (containerStore.askContainerOnOpen) {
      ctx.pendingExternalUrl.value = externalUrl
      return
    }
    await openExternalUrlInContainerAction(ctx, externalUrl, containerStore.defaultContainerId, containerStore.defaultWorkspaceId)
  })
}

function setupListeners(ctx: TabStoreContext) {
  if (ctx.listenersReady.value) return
  ctx.listenersReady.value = true
  registerLifecycleListeners(ctx)
  registerMetadataListeners(ctx)
  registerExternalEventListeners(ctx)
}

async function initAction(ctx: TabStoreContext) {
  ctx.tabs.value = await api.tab.list()
  ctx.mutedSites.value = await api.mutedSites.list()
  setupListeners(ctx)

  if (ctx.restoreReady.value) return

  if (ctx.tabs.value.length > 0) {
    await api.tab.restoreAll()
    const savedActiveId = localStorage.getItem(ACTIVE_TAB_KEY)
    const targetTab = ctx.workspaceTabs.value.find(t => !t.opensInChrome && t.id === savedActiveId)
      ?? ctx.workspaceTabs.value.find(t => !t.opensInChrome)

    if (targetTab) {
      await switchTab(ctx, targetTab.id)
    } else {
      ctx.activeTabId.value = null
      await api.tab.switch('')
    }
  }

  ctx.restoreReady.value = true
}

// ====== Store 定义 ======

export const useTabStore = defineStore('tab', () => {
  // -- 状态 --
  const tabs = ref<Tab[]>([])
  const activeTabId = ref<string | null>(null)
  const tabGroupFilterId = ref<string | null>(null)
  const navStates = ref<Map<string, NavState>>(new Map())
  const googleLogins = ref(new Map<string, GoogleLoginState>())
  const favicons = ref<Map<string, string>>(new Map())
  const faviconVersions = ref<Map<string, number>>(new Map())
  const frozenTabIds = ref<Set<string>>(new Set())
  const closingTabIds = ref<Set<string>>(new Set())
  const proxyInfos = ref<Map<string, TabProxyInfo>>(new Map())
  const mutedSites = ref<string[]>([])
  const zoomLevels = ref<Map<string, number>>(new Map())
  const pendingExternalUrl = ref<string | null>(null)
  const recentlyClosedTabs = ref<ClosedTabSnapshot[]>([])
  const listenersReady = { value: false }
  const restoreReady = { value: false }

  // -- 布局 --
  const tabLayout = ref<TabLayout>((localStorage.getItem(TAB_LAYOUT_KEY) as TabLayout) || 'horizontal')
  function toggleLayout() {
    tabLayout.value = tabLayout.value === 'horizontal' ? 'vertical' : 'horizontal'
    localStorage.setItem(TAB_LAYOUT_KEY, tabLayout.value)
  }
  function setTabLayout(layout: TabLayout) {
    tabLayout.value = layout
    localStorage.setItem(TAB_LAYOUT_KEY, layout)
  }
  const bookmarkBarVisible = ref(localStorage.getItem(BOOKMARK_BAR_KEY) !== 'false')
  function toggleBookmarkBar() {
    bookmarkBarVisible.value = !bookmarkBarVisible.value
    localStorage.setItem(BOOKMARK_BAR_KEY, String(bookmarkBarVisible.value))
  }
  const tabPageLabelVisible = ref(localStorage.getItem(TAB_PAGE_LABEL_KEY) !== 'false')
  function toggleTabPageLabel() {
    tabPageLabelVisible.value = !tabPageLabelVisible.value
    localStorage.setItem(TAB_PAGE_LABEL_KEY, String(tabPageLabelVisible.value))
  }
  // 标签外观：仅图标模式（未激活标签只显示网站图标）
  const tabIconOnly = ref(localStorage.getItem(TAB_ICON_ONLY_KEY) === 'true')
  function toggleTabIconOnly() {
    tabIconOnly.value = !tabIconOnly.value
    localStorage.setItem(TAB_ICON_ONLY_KEY, String(tabIconOnly.value))
  }

  // -- 分组模式 --
  const tabGroupMode = ref<TabGroupMode>(loadTabGroupMode())
  function setTabGroupMode(mode: TabGroupMode) {
    tabGroupMode.value = mode
    localStorage.setItem(TAB_GROUP_KEY, mode)
    // 过滤键语义随模式变化（分组 id / 容器 id / 站点名），切换时清掉旧过滤，避免误隐藏标签
    tabGroupFilterId.value = null
  }
  function setTabGroupFilter(groupId: string | null) { tabGroupFilterId.value = groupId }
  function clearTabGroupFilter() { tabGroupFilterId.value = null }
  const tabGroupEnabled = computed(() => tabGroupMode.value !== 'none')

  // -- 计算属性 --
  const sortedTabs = computed(() =>
    [...tabs.value].sort((a, b) => {
      if (a.pinned && !b.pinned) return -1
      if (!a.pinned && b.pinned) return 1
      return a.order - b.order
    })
  )

  const workspaceTabs = computed(() => {
    const pageIds = getWorkspacePageIds()
    let result = sortedTabs.value.filter((t) => {
      if (t.pageId) return pageIds.has(t.pageId)
      if (t.workspaceId) return t.workspaceId === useWorkspaceStore().activeWorkspaceId
      return true
    })
    if (tabGroupFilterId.value) {
      if (tabGroupMode.value === 'site') {
        // site 模式过滤键为站点名
        result = result.filter((t) => getSiteGroupName(t.url) === tabGroupFilterId.value)
      } else {
        const filteredPageIds = new Set(
          usePageStore().pages.filter((p) => p.groupId === tabGroupFilterId.value).map((p) => p.id)
        )
        result = result.filter((t) => filteredPageIds.has(t.pageId) || !t.pageId)
      }
    }
    return result
  })

  const groupedSortedTabs = computed(() => {
    if (!tabGroupEnabled.value) return sortedTabs.value
    return buildGroupedTabsNoInternal(sortedTabs.value, tabGroupMode.value)
  })

  const groupedWorkspaceTabs = computed(() => {
    if (!tabGroupEnabled.value) return workspaceTabs.value
    return buildGroupedTabs(workspaceTabs.value, tabGroupMode.value)
  })

  const tabsById = computed(() => new Map(tabs.value.map(tab => [tab.id, tab])))
  const activeTab = computed(() => tabsById.value.get(activeTabId.value ?? '') ?? null)
  const activeNavState = computed((): NavState => {
    if (!activeTabId.value) return { canGoBack: false, canGoForward: false, isLoading: false }
    return navStates.value.get(activeTabId.value) ?? { canGoBack: false, canGoForward: false, isLoading: false }
  })
  const activeProxyInfo = computed((): TabProxyInfo | null => {
    if (!activeTabId.value) return null
    return proxyInfos.value.get(activeTabId.value) ?? null
  })
  const activeZoomLevel = computed((): number => {
    if (!activeTabId.value) return 0
    return zoomLevels.value.get(activeTabId.value) ?? 0
  })
  const isInternalPage = computed(() => !!activeTab.value?.url?.startsWith('sessionbox://'))
  const internalPagePath = computed(() => {
    const url = activeTab.value?.url
    if (!url?.startsWith('sessionbox://')) return null
    return url.replace('sessionbox://', '')
  })

  // -- Context（传给提取出的外部函数）--
  const ctx: TabStoreContext = {
    tabs, tabsById, activeTabId, tabGroupFilterId, navStates, googleLogins, favicons, faviconVersions,
    frozenTabIds, closingTabIds, proxyInfos, mutedSites, zoomLevels, pendingExternalUrl,
    recentlyClosedTabs, sortedTabs, workspaceTabs, listenersReady, restoreReady
  }

  // -- Actions（委托给外部函数）--
  const loadTabs = async () => {
    ctx.tabs.value = await api.tab.list()
  }

  const createTab = (pageId: string, targetPaneId?: string | null) =>
    createTabAction(ctx, pageId, targetPaneId)
  const createTabForSite = (url: string, pageId?: string, targetPaneId?: string | null) =>
    createTabForSiteAction(ctx, url, pageId, targetPaneId)
  const createTabInDefaultSession = (url: string, targetPaneId?: string | null) =>
    createTabInDefaultSessionAction(ctx, url, targetPaneId)
  const closeTab = (tabId: string) => closeTabAction(ctx, tabId)
  async function closeAllForDataReset() {
    await closeTabsSequentially(ctx, tabs.value.map(tab => tab.id))
    recentlyClosedTabs.value = []
    clearTabGroupFilter()
  }
  const closeOtherTabs = (keepTabId: string) => closeOtherTabsAction(ctx, keepTabId)
  const closeLeftTabs = (anchorTabId: string) => closeLeftTabsAction(ctx, anchorTabId)
  const closeRightTabs = (anchorTabId: string) => closeRightTabsAction(ctx, anchorTabId)
  const switchTab_ = (tabId: string) => switchTab(ctx, tabId)
  const updateTab = (tabId: string, data: Partial<Omit<Tab, 'id'>>) => updateTabAction(ctx, tabId, data)
  const reorderTabs = async (tabIds: string[]) => {
    tabIds.forEach((id, order) => {
      const t = tabsById.value.get(id)
      if (t) t.order = order
    })
    await api.tab.reorder(tabIds)
  }
  const navigate = (tabId: string, url: string) => navigateAction(ctx, tabId, url)
  const openInternalPage = (path: string) => openInternalPageAction(ctx, path)
  const goBack = (tabId: string) => api.tab.goBack(tabId)
  const goForward = (tabId: string) => api.tab.goForward(tabId)
  const reload = (tabId: string) => api.tab.reload(tabId)
  const forceReload = (tabId: string) => api.tab.forceReload(tabId)
  const zoomIn = (tabId: string) => zoomInAction(ctx, tabId)
  const zoomOut = (tabId: string) => zoomOutAction(ctx, tabId)
  const zoomReset = (tabId: string) => zoomResetAction(ctx, tabId)
  const fetchZoomLevel = (tabId: string) => fetchZoomLevelAction(ctx, tabId)
  const detectProxy = (tabId: string) => api.tab.detectProxy(tabId)
  const setProxyEnabled = (tabId: string, enabled: boolean) => api.tab.setProxyEnabled(tabId, enabled)
  const applyProxy = (tabId: string, proxyId: string | null) => api.tab.applyProxy(tabId, proxyId)
  const openDevTools = (tabId: string) => api.tab.openDevTools(tabId)
  const openInNewWindow = async (tabId: string) => {
    await api.tab.openInNewWindow(tabId)
    await closeTabAction(ctx, tabId)
  }
  const openAtTaskbar = async (tabId: string) => {
    await api.tab.openAtTaskbar(tabId)
    await closeTabAction(ctx, tabId)
  }
  const openInBrowser = async (tabId: string) => {
    await api.tab.openInBrowser(tabId)
    await closeTabAction(ctx, tabId)
  }
  const toggleMute = (tabId: string) => toggleMuteAction(ctx, tabId)
  const muteSite = async (hostname: string) => {
    await api.mutedSites.add(hostname)
    mutedSites.value = await api.mutedSites.list()
  }
  const unmuteSite = async (hostname: string) => {
    await api.mutedSites.remove(hostname)
    mutedSites.value = await api.mutedSites.list()
  }
  const isSiteMuted = (hostname: string): boolean =>
    mutedSites.value.some((site) => hostname === site || hostname.endsWith(`.${site}`))
  const togglePin = (tabId: string) => togglePinAction(ctx, tabId)
  const restoreTab = () => restoreTabAction(ctx)
  const gotoTab = (index: number): boolean => {
    const currentTabs = workspaceTabs.value
    if (currentTabs.length === 0) return false
    const targetTab = currentTabs[Math.min(index - 1, currentTabs.length - 1)]
    if (targetTab) { switchTab_(targetTab.id); return true }
    return false
  }
  const gotoLastTab = (): boolean => {
    const currentTabs = workspaceTabs.value
    if (currentTabs.length === 0) return false
    const lastTab = currentTabs[currentTabs.length - 1]
    if (lastTab) { switchTab_(lastTab.id); return true }
    return false
  }
  const openExternalUrlInContainer = (url: string, containerId: string, workspaceId?: string) =>
    openExternalUrlInContainerAction(ctx, url, containerId, workspaceId)
  const cancelExternalUrl = () => { pendingExternalUrl.value = null }
  const init = () => initAction(ctx)

  // -- Watchers --
  const workspaces = useWorkspaceStore()
  watch(activeTabId, id => {
    if (!id) return
    localStorage.setItem(ACTIVE_TAB_KEY, id)
    workspaces.lastTabIds.set(workspaces.activeWorkspaceId, id)
  })
  watch(() => useWorkspaceStore().activeWorkspaceId, () => {
    if (tabs.value.length === 0) return
    if (workspaceTabs.value.some((t) => t.id === activeTabId.value)) return
    const lastId = workspaces.lastTabIds.get(workspaces.activeWorkspaceId)
    const first = workspaceTabs.value.find(t => t.id === lastId && !t.opensInChrome)
      ?? workspaceTabs.value.find(t => !t.opensInChrome)
    if (first) {
      switchTab_(first.id)
    } else {
      activeTabId.value = null
      api.tab.switch('')
    }
  })

  return {
    tabs, activeTabId, tabGroupFilterId, navStates, googleLogins, favicons, faviconVersions, frozenTabIds, closingTabIds,
    sortedTabs, workspaceTabs, groupedWorkspaceTabs, activeTab, activeNavState, activeProxyInfo,
    isInternalPage, internalPagePath, tabLayout, toggleLayout, setTabLayout, bookmarkBarVisible, toggleBookmarkBar,
    tabPageLabelVisible, toggleTabPageLabel,
    tabIconOnly, toggleTabIconOnly,
    tabGroupEnabled, tabGroupMode, setTabGroupMode, setTabGroupFilter, clearTabGroupFilter,
    groupedSortedTabs, loadTabs, createTab, createTabForSite, createTabInDefaultSession, closeTab, closeOtherTabs,
    closeAllForDataReset, closeLeftTabs, closeRightTabs, switchTab: switchTab_,
    updateTab, reorderTabs, navigate, openInternalPage, goBack, goForward, reload, forceReload,
    zoomIn, zoomOut, zoomReset, zoomLevels, fetchZoomLevel, activeZoomLevel, detectProxy,
    setProxyEnabled, applyProxy, openDevTools, openInNewWindow, openAtTaskbar, openInBrowser, toggleMute,
    muteSite, unmuteSite, mutedSites, isSiteMuted, togglePin, restoreTab, gotoTab, gotoLastTab,
    pendingExternalUrl, openExternalUrlInContainer, cancelExternalUrl, init
  }
})
