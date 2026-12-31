<script setup lang="ts">
import { Bot, Globe, LayoutGrid, Plus, Snowflake, Trash2, X } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import WorkspaceIcon from './sidebar/WorkspaceIcon.vue'
import { useTabPreviews } from '@/composables/useTabPreviews'
import { useTabStore } from '@/stores/tab'
import type { Tab, Workspace } from '@/types'
import type { AgentSpace } from '../../shared/mcp'

defineProps<{
  cards: { workspace: Workspace; tab: Tab; count: number; control?: AgentSpace['control'] }[]
  activeId: string
  deleting: Set<string>
  clearing: boolean
  finishedCount: number
}>()

const emit = defineEmits<{
  close: []
  select: [id: string, tab: Tab]
  delete: [workspace: Workspace]
  clearFinished: []
  create: []
}>()

const tabs = useTabStore()
// 仅在工作区概览打开时挂载。
const { screenshots, vPreview } = useTabPreviews(() => true, 'workspaces')

function previewId(tab: Tab) {
  if (tab.opensInChrome || tabs.frozenTabIds.has(tab.id) || tab.url.startsWith('sessionbox://')) return ''
  return tab.id
}

function placeholder(tab: Tab) {
  if (tab.opensInChrome) return '外部 Chrome 窗口'
  if (tabs.frozenTabIds.has(tab.id)) return '已休眠'
  if (tab.url.startsWith('sessionbox://')) return tab.title
  return screenshots.value.has(tab.id) ? '页面尚未显示' : '正在获取预览…'
}
</script>

<template>
  <Dialog
    :open="true"
    @update:open="!$event && emit('close')"
  >
    <DialogContent
      :show-close-button="false"
      class="h-screen w-screen max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none border-0 bg-popover p-0 sm:max-w-none"
    >
      <header class="relative flex h-16 items-center justify-center gap-4 px-14">
        <DialogTitle class="flex items-center gap-2 text-sm font-medium">
          <LayoutGrid class="size-4 text-muted-foreground" />
          工作区概览
          <span class="text-muted-foreground tabular-nums">{{ cards.length }}</span>
        </DialogTitle>
        <DialogDescription class="sr-only">
          按工作区显示实时预览，点击卡片切换，按 Esc 退出。
        </DialogDescription>
        <DialogClose
          class="absolute right-5 rounded-full p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="关闭工作区概览"
          title="关闭 (Esc)"
        >
          <X class="size-5" />
        </DialogClose>
        <Button
          variant="outline"
          size="sm"
          class="text-xs text-muted-foreground hover:text-destructive"
          :disabled="clearing || deleting.size > 0 || !finishedCount"
          title="清理所有已结束的 Agent 工作区，包括空工作区。保留运行中和已接管的任务"
          @click="emit('clearFinished')"
        >
          <Trash2 class="size-3.5" />
          {{ clearing ? '清理中…' : '清理已结束的 Agent 工作区' }}
          <span class="tabular-nums">{{ finishedCount }}</span>
        </Button>
      </header>

      <div class="overflow-y-auto px-[5vw] pt-4 pb-12">
        <div class="mx-auto grid max-w-[1760px] grid-cols-1 gap-x-[3vw] gap-y-8 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          <div
            v-for="{ workspace, tab, count, control } in cards"
            :key="workspace.id"
            v-preview="previewId(tab)"
            class="relative min-w-0"
          >
            <button
              class="group w-full rounded-xl text-left outline-none"
              :aria-current="activeId === workspace.id"
              :title="tab.title || workspace.title"
              @click="emit('select', workspace.id, tab)"
            >
              <span
                class="relative flex aspect-[8/5] items-center justify-center overflow-hidden rounded-xl border bg-muted ring-offset-popover transition-shadow group-hover:ring-2 group-hover:ring-primary/50 group-hover:ring-offset-2 group-focus-visible:ring-2 group-focus-visible:ring-primary group-focus-visible:ring-offset-2"
                :class="{ 'ring-2 ring-primary ring-offset-2': activeId === workspace.id }"
              >
                <img
                  v-if="screenshots.get(tab.id)"
                  :src="screenshots.get(tab.id)!"
                  alt=""
                  class="absolute inset-0 size-full object-cover object-top"
                >
                <span
                  v-else
                  class="flex flex-col items-center gap-2 text-xs text-muted-foreground"
                >
                  <Snowflake
                    v-if="tabs.frozenTabIds.has(tab.id)"
                    class="size-6"
                  />
                  <Globe
                    v-else
                    class="size-6"
                  />
                  {{ placeholder(tab) }}
                </span>
                <span
                  v-if="control"
                  class="absolute top-2 left-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-white shadow"
                  :class="control === 'agent' ? 'bg-blue-600' : 'bg-amber-700'"
                >
                  <span
                    class="size-1.5 rounded-full bg-current"
                    :class="{ 'animate-pulse': control === 'agent' }"
                  />
                  {{ control === 'agent' ? 'Running' : '已接管' }}
                </span>
              </span>
              <span class="mt-3 flex items-center gap-2 px-0.5">
                <span
                  class="flex size-5 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white"
                  :style="{ backgroundColor: workspace.color }"
                >
                  <WorkspaceIcon
                    :icon="workspace.icon"
                    :fallback="workspace.title.charAt(0)"
                  />
                </span>
                <span class="truncate text-sm font-semibold">{{ workspace.title }}</span>
                <span
                  v-if="workspace.source === 'agent'"
                  class="flex shrink-0 items-center gap-1 text-xs text-blue-600 dark:text-blue-400"
                ><Bot class="size-3.5" />Agent 创建</span>
                <span class="ml-auto shrink-0 text-xs text-muted-foreground">{{ count }} 个标签</span>
              </span>
            </button>
            <button
              v-if="workspace.source === 'agent'"
              type="button"
              class="absolute right-2 top-2 flex size-8 items-center justify-center rounded-full border border-white/20 bg-black/65 text-white shadow-sm backdrop-blur-sm transition-colors hover:bg-red-600 focus-visible:bg-red-600 disabled:opacity-50"
              :disabled="clearing || deleting.has(workspace.id)"
              :aria-label="`删除工作区 ${workspace.title}`"
              :title="control ? '停止任务并删除工作区及标签页' : '删除工作区及标签页'"
              @click.stop="emit('delete', workspace)"
            >
              <Trash2 class="size-4" />
            </button>
          </div>
          <button
            class="flex aspect-[8/5] flex-col items-center justify-center gap-2 self-start rounded-xl border border-dashed border-foreground/20 bg-muted/30 text-sm text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground"
            @click="emit('create')"
          >
            <Plus
              class="size-8"
              :stroke-width="1.5"
            />
            新建工作区
          </button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
