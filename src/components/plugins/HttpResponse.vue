<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Markdown } from 'vue-stream-markdown'
import 'vue-stream-markdown/index.css'
import { parsePreview } from '@/lib/http-preview'

const props = defineProps<{
  response?: Awaited<ReturnType<typeof window.api.plugin.httpSend>>
  stream: string
  pending: boolean
  error: string
  path: string
  elapsed?: number
  limit?: number
  pluginId: string
  route: string
  page: string
  imageRoute?: string
}>()
const mode = ref<'preview' | 'body' | 'headers'>('preview')
const text = computed(() => props.response?.text ?? props.stream)
const mime = computed(() => props.response?.headers['content-type'] || (props.stream ? 'text/event-stream' : ''))
const view = computed(() => parsePreview(text.value, mime.value, props.path, props.pending))
const raw = computed(() => {
  if (mode.value === 'headers') return JSON.stringify(props.response?.headers || {}, null, 2)
  try { return JSON.stringify(JSON.parse(text.value), null, 2) } catch { return text.value }
})
const objectUrl = ref('')
watch(() => props.response?.bytes, (bytes, _, cleanup) => {
  objectUrl.value = ''
  if (!bytes) return
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime.value }))
  objectUrl.value = url
  cleanup(() => URL.revokeObjectURL(url))
}, { immediate: true })
const media = computed(() => objectUrl.value
  ? [{ url: objectUrl.value, kind: mime.value.split('/')[0], job: undefined, index: undefined }]
  : view.value.media.slice(0, props.limit))
const fallbackUrls = new Set<string>()
onUnmounted(() => fallbackUrls.forEach(url => URL.revokeObjectURL(url)))
async function recoverImage(event: Event, job?: string, index?: number) {
  const img = event.target as HTMLImageElement
  if (!props.imageRoute || !job || index == null || img.src.startsWith('blob:')) return
  const previous = img.src
  try {
    const { bytes, mime } = await window.api.plugin.httpImage(props.pluginId, props.route, props.page, job, index)
    if (!img.isConnected || previous !== img.src) return
    img.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }))
    fallbackUrls.add(img.src)
  } catch { img.alt = '当前账号无法加载此图片' }
}
const hasPreview = computed(() => media.value.length || view.value.markdown || view.value.reasoning)
// 插件响应不执行 HTML，也不让 Markdown 里的链接接管调试窗口。
const renderers = {
  html: ({ node }: any) => String(node.value || ''),
  image: ({ node }: any) => String(node.alt || ''),
  link: ({ node }: any) => String(node.url || '')
}
</script>

<template>
  <div class="flex items-center gap-3 border-b pb-2">
    <button :class="{ 'font-semibold text-primary': mode === 'preview' }" @click="mode = 'preview'">预览</button>
    <button :class="{ 'font-semibold text-primary': mode === 'body' }" @click="mode = 'body'">响应体</button>
    <button :disabled="!response" :class="{ 'font-semibold text-primary': mode === 'headers' }" @click="mode = 'headers'">响应头</button>
    <span v-if="pending" class="ml-auto text-xs text-muted-foreground">{{ stream ? '流式接收中…' : '请求中…' }}</span>
    <template v-else-if="response">
      <strong class="ml-auto" :class="response.status >= 400 ? 'text-destructive' : 'text-emerald-600'">HTTP {{ response.status }}</strong>
      <span v-if="elapsed != null" class="text-xs text-muted-foreground">{{ elapsed }} ms</span>
    </template>
  </div>
  <div class="flex-1 min-h-0 overflow-auto select-text break-words space-y-3">
    <p v-if="error" class="text-destructive">{{ error }}</p>
    <template v-if="mode === 'preview' && hasPreview">
      <details v-if="view.reasoning" class="text-xs text-muted-foreground whitespace-pre-wrap"><summary class="cursor-pointer">思考过程</summary>{{ view.reasoning }}</details>
      <Markdown v-if="view.markdown" :content="view.markdown" :mode="pending ? 'streaming' : 'static'"
        :node-renderers="renderers" :previewers="false" :harden-options="{ allowedProtocols: ['https', 'http'], allowDataImages: false }" />
      <div v-if="media.length" class="grid gap-3" :class="{ 'grid-cols-2': media.length > 1 }">
        <figure v-for="(item, i) in media" :key="i" class="min-w-0 rounded-lg border bg-muted/20 p-2">
          <img v-if="item.kind === 'image'" :src="item.url" :alt="'图片 ' + (i+1)" loading="lazy" @error="recoverImage($event, item.job, item.index)" referrerpolicy="no-referrer" class="mx-auto max-h-[65vh] object-contain" />
          <video v-else-if="item.kind === 'video'" controls preload="metadata" :src="item.url" class="w-full max-h-[65vh]" />
          <audio v-else controls preload="metadata" :src="item.url" class="w-full" />
        </figure>
      </div>
    </template>
    <pre v-else-if="text || response" class="whitespace-pre-wrap break-all text-xs">{{ raw || '（空响应）' }}</pre>
    <p v-else-if="!pending && !error" class="text-xs text-muted-foreground">发送请求后在此查看响应</p>
  </div>
</template>
