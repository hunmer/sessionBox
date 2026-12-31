<script setup lang="ts">
import { computed, ref } from 'vue'
import { Bot, ChevronUp, Hand, LayoutGrid, Square } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import type { SpaceControl } from '../../../shared/mcp'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useMcpStore } from '@/stores/mcp'
import { useTabStore } from '@/stores/tab'
import { useWorkspaceStore } from '@/stores/workspace'

const mcp = useMcpStore()
const tabs = useTabStore()
const workspaces = useWorkspaceStore()
const current = computed(() => mcp.spaces.find(s => s.workspaceId === workspaces.activeWorkspaceId))
const pending = ref(false)
const emit = defineEmits<{ overview: [] }>()

async function control(action: SpaceControl) {
  const space = current.value
  if (!space || pending.value) return
  pending.value = true
  try {
    await window.api.mcp.control(space.workspaceId, action)
    if (action === 'takeover' && current.value?.workspaceId === space.workspaceId && tabs.activeTabId !== space.tabId) {
      await mcp.activateSpace(space)
    }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '切换控制权失败')
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <!-- 保留独立高度，避免被原生 WebContentsView 遮挡。 -->
  <div class="flex h-10 shrink-0 items-center gap-2 border-t bg-muted/40 px-2 text-xs">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button
          size="sm"
          variant="ghost"
          class="h-7 gap-1.5 text-xs"
          aria-label="切换 Agent 工作区"
        >
          <Bot class="size-4 text-blue-500" />
          <span class="tabular-nums">{{ mcp.spaces.length }}</span>
          <ChevronUp class="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        class="max-h-72 w-64 overflow-y-auto"
      >
        <DropdownMenuItem
          v-for="space in mcp.spaces"
          :key="space.workspaceId"
          :class="{ 'bg-accent': current?.workspaceId === space.workspaceId }"
          @select="mcp.activateSpace(space)"
        >
          <span class="flex-1 truncate">{{ space.title }}</span>
          <span
            class="text-xs"
            :class="space.control === 'agent' ? 'text-blue-500' : 'text-amber-500'"
          >{{ space.control === 'agent' ? 'Agent 操作中' : '由你控制' }}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem @select="emit('overview')">
          <LayoutGrid class="size-4" />标签页概览
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>

    <template v-if="current">
      <button
        class="min-w-0 flex-1 truncate text-left font-medium hover:underline"
        :title="current.title"
        @click="mcp.activateSpace(current)"
      >
        {{ current.title }}
        <span
          v-if="tabs.activeTabId !== current.tabId"
          class="ml-1 text-muted-foreground"
        >查看任务页</span>
      </button>
      <span
        role="status"
        class="shrink-0"
        :class="current.control === 'agent' ? 'text-blue-600 dark:text-blue-400' : 'text-amber-600 dark:text-amber-400'"
      >{{ current.control === 'agent' ? 'Agent 操作中' : '由你控制' }}</span>
      <Button
        variant="outline"
        size="sm"
        class="h-7 text-xs"
        :disabled="pending"
        @click="control(current.control === 'agent' ? 'takeover' : 'resume')"
      >
        <component
          :is="current.control === 'agent' ? Hand : Bot"
          class="size-3.5"
        />
        {{ current.control === 'agent' ? '接管' : '交还 Agent' }}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        class="h-7 text-xs text-destructive hover:text-destructive"
        title="停止 Agent，保留工作区"
        :disabled="pending"
        @click="control('stop')"
      >
        <Square class="size-3 fill-current" />
        停止
      </Button>
    </template>
    <button
      v-else-if="mcp.spaces.length"
      class="min-w-0 flex-1 truncate text-left text-muted-foreground hover:text-foreground"
      @click="mcp.activateSpace(mcp.spaces[0])"
    >
      查看后台任务 · {{ mcp.spaces[0].title }}
    </button>
  </div>
</template>
