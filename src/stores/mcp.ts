import { defineStore } from 'pinia'
import { ref, computed, nextTick, onScopeDispose, shallowRef } from 'vue'
import type { AgentSpace } from '../../shared/mcp'
import type { Tab, Workspace } from '@/types'
import { useWorkspaceStore } from './workspace'
import { useTabStore } from './tab'

const api = window.api

export const useMcpStore = defineStore('mcp', () => {
  const enabled = ref(false)
  const running = ref(false)
  const toolCount = ref(0)
  const port = ref(9527)
  const spaces = shallowRef<AgentSpace[]>([])
  const workspaceStore = useWorkspaceStore()
  const tabStore = useTabStore()

  async function activateSpace({ workspaceId, tabId }: Pick<AgentSpace, 'workspaceId' | 'tabId'>) {
    tabStore.clearTabGroupFilter()
    workspaceStore.activate(workspaceId)
    await nextTick()
    if (workspaceStore.activeWorkspaceId === workspaceId && tabStore.activeTabId !== tabId) {
      await tabStore.switchTab(tabId)
    }
  }

  onScopeDispose(api.on('mcp:spaces', payload => {
    spaces.value = payload as AgentSpace[]
  }))
  onScopeDispose(api.on('mcp:deleted', payload => {
    const removed = payload as { workspaceId: string } | { workspaceIds: string[] }
    workspaceStore.removeWorkspaces('workspaceIds' in removed ? removed.workspaceIds : [removed.workspaceId])
  }))
  onScopeDispose(api.on('mcp:open', payload => {
    const { workspace, tab, activate } = payload as { workspace: Workspace; tab: Tab; activate: boolean }
    if (!workspaceStore.workspaces.some(w => w.id === workspace.id)) workspaceStore.workspaces.push(workspace)
    if (!tabStore.tabs.some(t => t.id === tab.id)) tabStore.tabs.push(tab)
    if (activate) return activateSpace({ workspaceId: workspace.id, tabId: tab.id })
  }))

  const browserUrl = computed(() => `http://127.0.0.1:${port.value}/mcp`)
  const sseUrl = computed(() => `http://127.0.0.1:${port.value}/sse`)

  async function refreshStatus() {
    const status = await api.mcp.getStatus()
    enabled.value = status.enabled
    running.value = status.running
    toolCount.value = status.toolCount
    port.value = status.port
  }

  async function startServer() {
    await api.mcp.start()
    running.value = true
    enabled.value = true
    await refreshStatus()
  }

  async function stopServer() {
    await api.mcp.stop()
    running.value = false
    enabled.value = false
    await refreshStatus()
  }

  async function init() {
    const previous = spaces.value
    const [initial] = await Promise.all([api.mcp.listSpaces(), refreshStatus()])
    // 初始化期间若收到接管推送，保留最新状态。
    if (spaces.value === previous) spaces.value = initial
  }

  return {
    spaces,
    activateSpace,
    enabled,
    running,
    toolCount,
    port,
    browserUrl,
    sseUrl,
    refreshStatus,
    startServer,
    stopServer,
    init
  }
})
