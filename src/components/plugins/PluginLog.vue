<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { ArrowDownToLine, Eraser, Search, Terminal } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'

const name = new URLSearchParams(location.search).get('name') || '插件'
document.title = name + ' · 实时日志'
const lines = ref<string[]>([])
const search = ref('')
const level = ref('')
const follow = ref(true)
const error = ref('')
const output = ref<HTMLElement>()
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase()
  return lines.value.filter(line => (!level.value || line.includes('[' + level.value + ']')) &&
    (!term || line.toLowerCase().includes(term)))
})

function scrollToEnd() {
  void nextTick(() => {
    if (follow.value && output.value) output.value.scrollTop = output.value.scrollHeight
  })
}

function toggleFollow() {
  follow.value = !follow.value
  scrollToEnd()
}

const stop = window.api.on('plugin-log', chunk => {
  if (typeof chunk !== 'string' || !chunk) return
  lines.value.push(...chunk.trimEnd().split(/\r?\n/))
  if (lines.value.length > 2000) lines.value.splice(0, lines.value.length - 2000)
  scrollToEnd()
})
onUnmounted(stop)
onMounted(async () => {
  try { await window.api.plugin.followLog() }
  catch (e) { error.value = String(e) }
})
</script>

<template>
  <main class="flex h-screen flex-col bg-background text-sm text-foreground">
    <header class="flex items-center gap-3 border-b px-4 py-3">
      <Terminal class="size-5" />
      <h1 class="truncate font-semibold">{{ name }} · 实时日志</h1>
      <span class="ml-auto text-xs text-muted-foreground">{{ filtered.length }} / {{ lines.length }} 行</span>
      <Button :variant="follow ? 'secondary' : 'outline'" size="sm" :aria-pressed="follow" @click="toggleFollow">
        <ArrowDownToLine class="size-4" />自动滚动{{ follow ? '开启' : '关闭' }}
      </Button>
      <Button variant="ghost" size="sm" title="仅清空当前窗口，不删除文件" @click="lines = []">
        <Eraser class="size-4" />清空视图
      </Button>
    </header>
    <div class="flex items-center gap-3 border-b px-4 py-2">
      <Search class="size-4 text-muted-foreground" />
      <input v-model="search" type="search" placeholder="搜索日志" aria-label="搜索日志" class="min-w-0 flex-1 bg-transparent outline-none" />
      <select v-model="level" aria-label="日志级别" class="rounded-md border bg-background px-2 py-1 text-xs">
        <option value="">全部级别</option>
        <option v-for="item in ['INFO', 'WARN', 'ERROR']" :key="item">{{ item }}</option>
      </select>
    </div>
    <div ref="output" class="min-h-0 flex-1 select-text overflow-auto bg-muted/30 p-4 font-mono text-xs leading-6">
      <p v-if="error" class="text-destructive">{{ error }}</p>
      <p v-else-if="!filtered.length" class="text-muted-foreground">{{ lines.length ? '没有匹配的记录' : '等待插件写入日志…' }}</p>
      <div v-for="(line, i) in filtered" :key="i" class="whitespace-pre-wrap break-all"
        :class="line.includes('[ERROR]') ? 'text-destructive' : line.includes('[WARN]') ? 'text-amber-600 dark:text-amber-400' : ''">{{ line }}</div>
    </div>
  </main>
</template>
