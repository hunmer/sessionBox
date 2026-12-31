import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import type { Workspace } from '../types'

const api = window.api

const WORKSPACE_VIEW_KEY = 'sessionbox-workspace-view'
const ACTIVE_WORKSPACE_KEY = 'sessionbox-active-workspace-id'
const DEFAULT_WORKSPACE_ID = '__default__'

export type WorkspaceViewMode = 'grid' | 'icon'

export const useWorkspaceStore = defineStore('workspace', () => {
  // ====== 状态 ======
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref<string>(DEFAULT_WORKSPACE_ID)
  const workspaceHistory = ref<string[]>([])
  const lastTabIds = ref(new Map<string, string>())

  // 视图模式
  const viewMode = ref<WorkspaceViewMode>(
    (localStorage.getItem(WORKSPACE_VIEW_KEY) as WorkspaceViewMode) || 'grid'
  )

  // ====== 计算属性 ======
  const sortedWorkspaces = computed(() =>
    [...workspaces.value].sort((a, b) => a.order - b.order)
  )

  const activeWorkspace = computed(() =>
    workspaces.value.find((w) => w.id === activeWorkspaceId.value) ?? workspaces.value[0]
  )

  function isDefaultWorkspace(id: string): boolean {
    return id === DEFAULT_WORKSPACE_ID
  }

  // ====== 操作 ======
  async function loadWorkspaces() {
    workspaces.value = await api.workspace.list()
  }

  async function createWorkspace(title: string, color: string, icon?: string) {
    const workspace = await api.workspace.create(title, color, icon)
    workspaces.value.push(workspace)
    return workspace
  }

  async function updateWorkspace(id: string, data: Partial<Omit<Workspace, 'id'>>) {
    await api.workspace.update(id, data)
    const idx = workspaces.value.findIndex((w) => w.id === id)
    if (idx !== -1) workspaces.value[idx] = { ...workspaces.value[idx], ...data }
  }

  async function deleteWorkspace(id: string) {
    await api.workspace.delete(id)
    removeWorkspaces([id])
  }

  function removeWorkspaces(ids: string[]) {
    const removed = new Set(ids)
    removeFromHistory(removed)
    for (const id of removed) lastTabIds.value.delete(id)
    workspaces.value = workspaces.value.filter(w => !removed.has(w.id))
  }

  async function reorderWorkspaces(workspaceIds: string[]) {
    await api.workspace.reorder(workspaceIds)
    workspaceIds.forEach((id, order) => {
      const w = workspaces.value.find((w) => w.id === id)
      if (w) w.order = order
    })
  }

  // 激活工作区变化时持久化，以便重启后恢复
  watch(activeWorkspaceId, (id) => {
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, id)
  })

  /** 激活工作区，压入历史栈 */
  function activate(id: string) {
    if (activeWorkspaceId.value === id) return
    workspaceHistory.value.push(activeWorkspaceId.value)
    activeWorkspaceId.value = id
  }

  /** 关闭工作区，回到上一个 */
  function close(id: string) {
    if (isDefaultWorkspace(id)) return
    removeFromHistory(new Set([id]))
  }

  function removeFromHistory(ids: Set<string>) {
    const history = workspaceHistory.value.filter(id => !ids.has(id))
    if (ids.has(activeWorkspaceId.value)) {
      activeWorkspaceId.value = history.pop() || DEFAULT_WORKSPACE_ID
    }
    workspaceHistory.value = history
  }

  function setViewMode(mode: WorkspaceViewMode) {
    viewMode.value = mode
    localStorage.setItem(WORKSPACE_VIEW_KEY, mode)
  }

  async function init() {
    await loadWorkspaces()
    // 恢复上次激活的工作区
    const savedId = localStorage.getItem(ACTIVE_WORKSPACE_KEY)
    if (savedId && workspaces.value.some((w) => w.id === savedId)) {
      activeWorkspaceId.value = savedId
    }
  }

  return {
    workspaces,
    activeWorkspaceId,
    workspaceHistory,
    lastTabIds,
    viewMode,
    sortedWorkspaces,
    activeWorkspace,
    isDefaultWorkspace,
    loadWorkspaces,
    createWorkspace,
    updateWorkspace,
    deleteWorkspace,
    removeWorkspaces,
    reorderWorkspaces,
    activate,
    close,
    setViewMode,
    init
  }
})
