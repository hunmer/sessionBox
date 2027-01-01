<script setup lang="ts">
import type { FoundInPageResult } from 'electron'
import { onBeforeUnmount, ref, watch } from 'vue'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-vue-next'
import { useIpcEvent } from '@/composables/useIpc'
import { Button } from '@/components/ui/button'

const props = defineProps<{ tabId: string }>()
const emit = defineEmits<{ close: [] }>()
const input = ref<HTMLInputElement>()
const query = ref('')
const requestId = ref<number | null>(null)
const result = ref<FoundInPageResult>()
const unavailable = ref(false)

function focus() {
  input.value?.focus()
  input.value?.select()
}
defineExpose({ focus })

useIpcEvent('tab:found-in-page', (tabId, data) => {
  if (tabId === props.tabId) result.value = data as FoundInPageResult
})

async function find(direction?: 'previous' | 'next') {
  requestId.value = null
  unavailable.value = false
  const text = query.value
  const id = await window.api.tab.findInPage(props.tabId, text, direction).catch(() => null)
  if (text !== query.value) return
  requestId.value = id
  unavailable.value = !!text && id === null
}

watch(query, () => find())
onBeforeUnmount(() => {
  if (query.value) void window.api.tab.findInPage(props.tabId, '')
})

function handleEnter(event: KeyboardEvent) {
  if (!event.isComposing && query.value) void find(event.shiftKey ? 'previous' : 'next')
}
</script>

<template>
  <div
    class="flex h-6 w-full items-center gap-1 border-t bg-background px-3 text-xs text-muted-foreground"
    role="search"
    aria-label="页内搜索"
    @keydown.esc.stop="emit('close')"
  >
    <Search class="size-3" />
    <input
      ref="input"
      v-model="query"
      class="h-5 min-w-0 flex-1 bg-transparent px-1 text-foreground outline-none"
      placeholder="在当前页面中查找"
      aria-label="页内关键词"
      @keydown.enter="handleEnter"
    >
    <span
      aria-live="polite"
      class="tabular-nums"
    >
      <template v-if="unavailable">网页暂不可用</template>
      <template v-else-if="result && result.requestId === requestId">
        {{ result.activeMatchOrdinal }}/{{ result.matches }}
      </template>
    </span>
    <Button
      variant="ghost"
      size="icon"
      class="size-5"
      title="上一个 (Shift+Enter)"
      aria-label="上一个"
      :disabled="!query"
      @click="find('previous')"
    >
      <ChevronUp class="size-3" />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      class="size-5"
      title="下一个 (Enter)"
      aria-label="下一个"
      :disabled="!query"
      @click="find('next')"
    >
      <ChevronDown class="size-3" />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      class="size-5"
      title="关闭 (Esc)"
      aria-label="关闭搜索"
      @click="emit('close')"
    >
      <X class="size-3" />
    </Button>
  </div>
</template>
