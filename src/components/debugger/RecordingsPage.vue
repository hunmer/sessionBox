<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { getDomain } from 'tldts'
import { ClipboardPaste, Globe, Pencil, Search, Share2, Trash2, Video } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useChatUIStore } from '@/stores/chat-ui'
import { getFaviconUrl } from '@/lib/utils'
import RecordingDeleteDialog from './RecordingDeleteDialog.vue'
import { recordings, refreshRecordings, siteKey } from './recordings'

const query = ref('')
const site = ref('')
const failedIcons = ref(new Set<string>())
const deleteDialog = ref<InstanceType<typeof RecordingDeleteDialog>>()
const chatUIStore = useChatUIStore()
const busy = ref(new Set<string>())
const loading = ref(true)
const importing = ref(false)

const cards = computed(() => recordings.value.map(item => {
  const host = siteKey(item.initialUrl || '')
  const domain = getDomain(host) || host || '未指定网站'
  return { item, host: host || domain, domain }
}))
const sites = computed(() => new Map(cards.value.map(({ item, domain }) => [domain, item.initialUrl])))
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return cards.value.filter(({ item, host, domain }) =>
    (!site.value || domain === site.value) &&
    [item.name, host, item.initialUrl].some(value => value?.toLowerCase().includes(term))
  )
})

watch(sites, value => {
  if (!value.has(site.value)) site.value = ''
})

onMounted(async () => {
  try {
    await refreshRecordings()
  } catch {
    toast.error('读取录制列表失败')
  } finally {
    loading.value = false
  }
})

async function setEnabled(id: string, enabled: boolean) {
  if (busy.value.has(id)) return
  busy.value.add(id)
  try {
    const result = await window.api.debugger.updateActionPreset(id, { enabled })
    if (!result?.success) throw new Error(result?.error || '更新录制失败')
    const item = recordings.value.find(row => row.id === id)
    if (item) item.enabled = enabled
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '更新录制失败')
  } finally {
    busy.value.delete(id)
  }
}

async function shareRecording(id: string) {
  if (busy.value.has(id)) return
  busy.value.add(id)
  try {
    const result = await window.api.debugger.shareActionPreset(id)
    if (!result.success) return toast.error(result.error || '复制录制失败')
    toast.success('录制链接已复制，分享前请确认步骤中没有敏感信息')
  } catch {
    toast.error('复制录制失败')
  } finally {
    busy.value.delete(id)
  }
}

async function pasteRecording() {
  if (importing.value) return
  importing.value = true
  try {
    const result = await window.api.debugger.importActionPreset()
    if (result.cancelled) return
    if (!result.success) return result.error && toast.error(result.error)
    query.value = ''
    site.value = ''
  } catch {
    toast.error('导入录制失败')
  } finally {
    importing.value = false
  }
}

function editRecording(id: string) {
  chatUIStore.pendingDebuggerPreset = { id, editSteps: true }
  if (!chatUIStore.isDebuggerPanelVisible) chatUIStore.toggleDebuggerPanel()
}
</script>

<template>
  <main class="mx-auto min-h-full max-w-7xl space-y-5 p-6 text-foreground">
    <header class="flex flex-wrap items-center justify-between gap-4">
      <h1 class="flex items-center gap-2 text-xl font-semibold">
        <Video class="size-5 text-primary" />录制管理中心
        <span class="text-sm font-normal text-muted-foreground">{{ filtered.length }} / {{ cards.length }}</span>
      </h1>
      <div class="flex w-full items-center gap-2 sm:w-auto">
        <div class="relative min-w-0 flex-1 sm:w-72">
          <Search class="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="query" type="search" class="pl-9" placeholder="搜索录制名称或网址" aria-label="搜索录制" />
        </div>
        <Button class="shrink-0 gap-2" :disabled="importing" @click="pasteRecording">
          <ClipboardPaste class="size-4" />{{ importing ? '导入中…' : '粘贴导入' }}
        </Button>
      </div>
    </header>
    <div class="flex gap-2 overflow-x-auto pb-2" aria-label="按网站筛选">
      <Button size="sm" :variant="site ? 'outline' : 'secondary'" :aria-pressed="!site" @click="site = ''">全部网站</Button>
      <Button v-for="[host, url] in sites" :key="host" size="sm" class="shrink-0 gap-2"
        :variant="site === host ? 'secondary' : 'outline'" :aria-pressed="site === host" @click="site = host">
        <img v-if="url && !failedIcons.has(host)" :src="getFaviconUrl(url)" alt="" class="size-4 rounded-sm" @error="failedIcons.add(host)">
        <Globe v-else class="size-4" />{{ host }}
      </Button>
    </div>
    <div v-if="filtered.length" class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4">
      <article v-for="{ item, host } in filtered" :key="item.id"
        class="group flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md">
        <div class="flex items-center gap-2 text-xs text-muted-foreground">
          <img v-if="item.initialUrl && !failedIcons.has(host)" :src="getFaviconUrl(item.initialUrl)" alt="" class="size-5 rounded" @error="failedIcons.add(host)">
          <Globe v-else class="size-5" />
          <span class="flex-1 truncate" :title="item.initialUrl">{{ host }}</span>
          {{ item.enabled ? '已启用' : '已禁用' }}
          <Switch :model-value="item.enabled" :aria-label="item.name + ' 启用状态'" :disabled="busy.has(item.id)"
            @update:model-value="setEnabled(item.id, $event)" />
        </div>
        <h2 class="truncate font-medium" :class="{ 'text-muted-foreground': !item.enabled }" :title="item.name">{{ item.name }}</h2>
        <footer class="flex items-center justify-between">
          <span class="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{{ item.kind === 'web-script' ? 'JS' : item.kind === 'web-workflow' ? '填表' : item.stepCount + ' 步' }}</span>
          <div class="flex opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
            <Button v-if="item.kind !== 'web-script'" variant="ghost" size="icon" class="size-8" title="分享录制，复制链接" aria-label="分享录制" :disabled="busy.has(item.id)" @click="shareRecording(item.id)"><Share2 class="size-4" /></Button>
            <Button variant="ghost" size="icon" class="size-8" :title="item.kind === 'web-script' ? '打开脚本' : '编辑录制'" :aria-label="item.kind === 'web-script' ? '打开脚本' : '编辑录制'" :disabled="busy.has(item.id)" @click="editRecording(item.id)"><Pencil class="size-4" /></Button>
            <Button variant="ghost" size="icon" class="size-8 hover:text-destructive" title="删除录制" aria-label="删除录制" :disabled="busy.has(item.id)" @click="deleteDialog?.requestDelete(item)"><Trash2 class="size-4" /></Button>
          </div>
        </footer>
      </article>
    </div>
    <p v-else class="py-20 text-center text-sm text-muted-foreground">{{ loading ? '加载中…' : cards.length ? '没有匹配的录制' : '暂无已保存录制' }}</p>
    <RecordingDeleteDialog ref="deleteDialog" />
  </main>
</template>
