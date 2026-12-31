<script setup lang="ts">
import type { Component } from "vue"
import { ChevronDown, LayoutGrid, Pencil, Plus, Sun, Moon, Trash2 } from "lucide-vue-next"
import { computed, ref } from "vue"
import { toast } from 'vue-sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { Badge } from '@/components/ui/badge'

import WorkspaceOverview from './WorkspaceOverview.vue'
import WorkspaceDialog from './sidebar/WorkspaceDialog.vue'
import WorkspaceIcon from './sidebar/WorkspaceIcon.vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useMcpStore } from '@/stores/mcp'
import { useContainerStore } from '@/stores/container'
import { usePageStore } from '@/stores/page'
import { useTabStore } from '@/stores/tab'
import { useThemeStore } from '@/stores/theme'
import type { Tab, Workspace } from '@/types'

const props = defineProps<{
  workspaces: {
    id: string
    name: string
    logo: Component
    plan: string
    color?: string
    icon?: string
    source?: Workspace['source']
  }[]
  collapsed?: boolean
}>()

const workspaceStore = useWorkspaceStore()
const mcp = useMcpStore()
const spaces = computed(() => new Map(mcp.spaces.map(space => [space.workspaceId, space])))
const containerStore = useContainerStore()
const pageStore = usePageStore()
const tabStore = useTabStore()
const themeStore = useThemeStore()
const dialogOpen = ref(false)
const overviewOpen = ref(false)
const menuOpen = ref(false)
const deleting = ref(new Set<string>())
const clearing = ref(false)
const editingWorkspace = ref<Workspace | null>(null)

/** 切换亮色/暗色主题 */
function toggleTheme() {
  themeStore.setTheme(themeStore.theme === 'dark' ? 'light' : 'dark')
}

/** 当前激活工作区的完整信息（包含 logo） */
const activeWorkspaceInfo = computed(() =>
  props.workspaces.find((w) => w.id === workspaceStore.activeWorkspaceId) ?? props.workspaces[0]
)

// 一次按归属分组，独立标签和分组内的页面都计入工作区。
const cards = computed(() => {
  const groups = new Map<string, Tab[]>()
  for (const tab of tabStore.sortedTabs) {
    const page = tab.pageId && pageStore.getPage(tab.pageId)
    const id = (page ? containerStore.getGroup(page.groupId)?.workspaceId : tab.workspaceId) || '__default__'
    const tabs = groups.get(id)
    if (tabs) tabs.push(tab)
    else groups.set(id, [tab])
  }
  return workspaceStore.sortedWorkspaces.map(workspace => {
    const tabs = groups.get(workspace.id) ?? []
    const space = spaces.value.get(workspace.id)
    const preferred = space?.tabId ?? workspaceStore.lastTabIds.get(workspace.id)
    const tab = tabs.find(t => t.id === preferred && !t.opensInChrome)
      ?? tabs.find(t => !t.opensInChrome && !tabStore.frozenTabIds.has(t.id))
      ?? tabs.find(t => !t.opensInChrome) ?? tabs[0]
    return { workspace, tab, count: tabs.length, control: space?.control }
  })
})

const tabCountByWorkspace = computed(() => new Map(cards.value.map(c => [c.workspace.id, c.count])))
const previewCards = computed(() => cards.value.filter(card => card.count > 0))
const finishedCount = computed(() => cards.value.filter(card => !card.control && canQuickDelete(card.workspace)).length)

function canQuickDelete(workspace: Pick<Workspace, 'id' | 'source'>) {
  return workspace.source === 'agent' && !workspaceStore.isDefaultWorkspace(workspace.id)
}

function showDeleteError(error: unknown) {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
  toast.error(message || '删除工作区失败')
}

async function quickDelete(workspace: Pick<Workspace, 'id' | 'source'>) {
  const { id } = workspace
  if (!canQuickDelete(workspace) || clearing.value || deleting.value.has(id)) return
  deleting.value.add(id)
  try {
    await window.api.mcp.deleteWorkspace(id)
  } catch (error) {
    showDeleteError(error)
  } finally {
    deleting.value.delete(id)
  }
}

async function clearFinished() {
  if (clearing.value || deleting.value.size || !finishedCount.value) return
  clearing.value = true
  try {
    const { deleted, skipped } = await window.api.mcp.clearFinishedWorkspaces()
    const message = `已清理 ${deleted} 个 Agent 工作区`
    if (skipped) toast.info(`${message}，跳过 ${skipped} 个受保护的工作区`)
    else toast.success(message)
  } catch (error) {
    showDeleteError(error)
  } finally {
    clearing.value = false
  }
}

function openCard(id: string, tab: Tab) {
  overviewOpen.value = false
  if (!tab.opensInChrome) return mcp.activateSpace({ workspaceId: id, tabId: tab.id })
  workspaceStore.activate(id)
}

function handleAddWorkspace() {
  overviewOpen.value = false
  editingWorkspace.value = null
  dialogOpen.value = true
}

/** 打开编辑对话框（复用新建对话框，进入编辑模式） */
function handleEditWorkspace(workspace: typeof props.workspaces[0]) {
  editingWorkspace.value =
    workspaceStore.workspaces.find((w) => w.id === workspace.id) ?? {
      id: workspace.id,
      title: workspace.name,
      color: workspace.color || '#3b82f6',
      icon: workspace.icon,
      order: 0,
    }
  menuOpen.value = false
  dialogOpen.value = true
}

async function handleSave(data: { title: string; color: string; icon: string }) {
  if (editingWorkspace.value) {
    await workspaceStore.updateWorkspace(editingWorkspace.value.id, data)
  } else {
    await workspaceStore.createWorkspace(data.title, data.color, data.icon)
  }
}

async function handleDeleteWorkspace() {
  const workspace = editingWorkspace.value
  if (!workspace || workspaceStore.isDefaultWorkspace(workspace.id)) return
  await workspaceStore.deleteWorkspace(workspace.id)
}

function handleSelectWorkspace(workspace: typeof props.workspaces[0]) {
  const space = spaces.value.get(workspace.id)
  if (space) return mcp.activateSpace(space)
  workspaceStore.activate(workspace.id)
}
</script>

<template>
  <SidebarMenu
    v-if="activeWorkspaceInfo"
    :class="collapsed ? 'w-full justify-center' : ''"
  >
    <SidebarMenuItem :class="collapsed ? 'flex flex-col items-center gap-1' : 'flex items-center gap-1'">
      <DropdownMenu v-model:open="menuOpen">
        <DropdownMenuTrigger as-child>
          <SidebarMenuButton
            class="flex-1 min-w-0 px-1.5 flex items-center justify-center rounded-lg border border-sidebar-border"
            :class="collapsed ? '!p-1.5' : ''"
          >
            <div
              class="flex aspect-square items-center justify-center rounded-md text-white"
              :class="collapsed ? 'size-6' : 'size-5'"
              :style="{ backgroundColor: activeWorkspaceInfo.color || '#3b82f6' }"
            >
              <WorkspaceIcon
                :icon="activeWorkspaceInfo.icon"
                :fallback-icon="activeWorkspaceInfo.logo"
                :fallback="activeWorkspaceInfo.name.charAt(0)"
              />
            </div>
            <span
              v-if="!collapsed"
              class="truncate font-semibold"
            >{{ activeWorkspaceInfo.name }}</span>
            <ChevronDown
              v-if="!collapsed"
              class="opacity-50"
            />
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          class="w-80 max-w-[calc(100vw-1rem)] rounded-lg"
          align="start"
          side="bottom"
          :side-offset="4"
        >
          <DropdownMenuLabel class="text-xs text-muted-foreground">
            工作区
          </DropdownMenuLabel>
          <DropdownMenuItem
            v-for="workspace in workspaces"
            :key="workspace.id"
            class="group gap-2 p-2 hover:bg-gray-100 dark:hover:bg-gray-800"
            @click="handleSelectWorkspace(workspace)"
          >
            <div
              class="flex size-6 items-center justify-center rounded-md text-white"
              :style="{ backgroundColor: workspace.color || '#6b7280' }"
            >
              <WorkspaceIcon
                :icon="workspace.icon"
                :fallback-icon="workspace.logo"
                :fallback="workspace.name.charAt(0)"
              />
            </div>
            <span
              class="truncate flex-1"
              :title="workspace.name"
            >{{ workspace.name }}</span>
            <span
              v-if="spaces.get(workspace.id)?.control === 'agent'"
              class="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-500/10 px-1.5 py-0.5 text-xs font-medium text-blue-600 dark:text-blue-400"
            >
              <span class="size-1.5 rounded-full bg-current" />
              Running
            </span>
            <span
              v-else-if="spaces.get(workspace.id)?.control === 'user'"
              class="shrink-0 text-xs text-amber-600 dark:text-amber-400"
            >已接管</span>
            <span
              v-else-if="workspace.source === 'agent'"
              class="shrink-0 text-xs text-muted-foreground"
            >Agent 创建</span>
            <Badge
              v-if="tabCountByWorkspace.get(workspace.id)"
              class="ml-auto h-5 min-w-5 rounded-full px-1.5 text-[10px] tabular-nums"
              :style="{ backgroundColor: workspace.color || '#6b7280', borderColor: workspace.color || '#6b7280', color: '#fff' }"
            >
              {{ tabCountByWorkspace.get(workspace.id) }}
            </Badge>
            <!-- 编辑工作区：点击弹出编辑对话框 -->
            <button
              class="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100"
              :class="tabCountByWorkspace.get(workspace.id) ? '' : 'ml-auto'"
              title="编辑工作区"
              @click.stop="handleEditWorkspace(workspace)"
            >
              <Pencil class="size-3" />
            </button>
            <button
              v-if="canQuickDelete(workspace)"
              type="button"
              class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive disabled:opacity-50"
              :disabled="deleting.has(workspace.id)"
              :aria-label="`删除工作区 ${workspace.name}`"
              :title="spaces.has(workspace.id) ? '停止任务并删除工作区及标签页' : '删除工作区及标签页'"
              @keydown.enter.stop
              @keydown.space.stop
              @click.stop.prevent="quickDelete(workspace)"
            >
              <Trash2 class="size-3.5 text-current" />
            </button>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            class="gap-2 p-2"
            @click="handleAddWorkspace"
          >
            <div class="flex size-6 items-center justify-center rounded-md border bg-gray-100 dark:bg-gray-800">
              <Plus class="size-4 text-muted-foreground" />
            </div>
            <div class="font-medium text-muted-foreground">
              添加工作区
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SidebarMenuButton
        tooltip="工作区概览"
        title="工作区概览"
        aria-label="工作区概览"
        class="size-7 shrink-0 justify-center p-0"
        @click="overviewOpen = true"
      >
        <LayoutGrid class="size-4" />
      </SidebarMenuButton>
      <!-- 切换亮色/暗色主题 -->
      <SidebarMenuButton
        v-if="!collapsed"
        :tooltip="themeStore.theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'"
        class="ml-auto size-7 shrink-0 justify-center p-0"
        aria-label="切换主题"
        @click="toggleTheme"
      >
        <Sun
          v-if="themeStore.theme === 'dark'"
          class="size-4"
        />
        <Moon
          v-else
          class="size-4"
        />
      </SidebarMenuButton>
    </SidebarMenuItem>
  </SidebarMenu>

  <!-- 折叠状态下单独的主题切换按钮 -->
  <SidebarMenu
    v-if="collapsed"
    class="w-full justify-center"
  >
    <SidebarMenuItem class="flex justify-center">
      <SidebarMenuButton
        :tooltip="themeStore.theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'"
        class="size-8 p-0 flex items-center justify-center"
        aria-label="切换主题"
        @click="toggleTheme"
      >
        <Sun
          v-if="themeStore.theme === 'dark'"
          class="size-4"
        />
        <Moon
          v-else
          class="size-4"
        />
      </SidebarMenuButton>
    </SidebarMenuItem>
  </SidebarMenu>

  <WorkspaceOverview
    v-if="overviewOpen"
    :cards="previewCards"
    :active-id="workspaceStore.activeWorkspaceId"
    :deleting="deleting"
    :clearing="clearing"
    :finished-count="finishedCount"
    @close="overviewOpen = false"
    @select="openCard"
    @delete="quickDelete"
    @clear-finished="clearFinished"
    @create="handleAddWorkspace"
  />
  <WorkspaceDialog
    v-model:open="dialogOpen"
    :workspace="editingWorkspace"
    @save="handleSave"
    @delete="handleDeleteWorkspace"
  />
</template>
