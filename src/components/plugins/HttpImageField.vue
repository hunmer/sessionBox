<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from 'vue'
import type { HttpUpload } from '../../../shared/plugin-http'
import { UploadCloud } from 'lucide-vue-next'

const props = defineProps<{ name: string; config: HttpUpload; busy: boolean; uploading: boolean }>()
const emit = defineEmits<{ upload: [files: File[]] }>()
const value = defineModel<string | string[]>()
const input = ref<HTMLInputElement>()
const dragging = ref(false)
const multiple = computed(() => Array.isArray(value.value))
const urls = computed(() => Array.isArray(value.value) ? value.value : value.value ? [value.value] : [])
const limit = computed(() => props.config.maxFiles || 1)
const draft = ref('')
const warning = ref('')
const thumbnails = ref(new Map<string, string>())
let awaiting: File[] = []
let start = 0
function releaseUnused(keep: string[]) {
  for (const [url, blob] of thumbnails.value) {
    if (!keep.includes(url)) {
      URL.revokeObjectURL(blob)
      thumbnails.value.delete(url)
    }
  }
}
onUnmounted(() => releaseUnused([]))
watch(() => urls.value.slice(), (next, previous) => {
  releaseUnused(next)
  for (let i = start; i < next.length; i++) {
    const file = awaiting[i - start]
    if (!file || next[i] === previous[i] || thumbnails.value.has(next[i])) continue
    thumbnails.value.set(next[i], URL.createObjectURL(file))
  }
})
watch(() => props.busy, busy => { if (!busy) awaiting = [] }, { flush: 'post' })
function choose(list?: FileList | null) {
  dragging.value = false
  if (props.busy || !list?.length) return
  warning.value = ''
  start = multiple.value ? urls.value.length : 0
  if (list.length + start > limit.value) {
    warning.value = '最多上传 ' + limit.value + ' 张图片'
    return
  }
  awaiting = Array.from(list)
  emit('upload', awaiting)
}
function pick() {
  choose(input.value?.files)
  if (input.value) input.value.value = ''
}
function addUrl() {
  if (!draft.value || !Array.isArray(value.value)) return
  if (!/^https:\/\/\S+$/i.test(draft.value) || !URL.canParse(draft.value)) {
    warning.value = '请使用 HTTPS 图片地址'
    return
  }
  if (value.value.length < limit.value) value.value = [...value.value, draft.value]
  warning.value = draft.value = ''
}
function remove(i: number) {
  value.value = multiple.value ? urls.value.filter((_, j) => j !== i) : ''
  warning.value = ''
}
</script>

<template>
  <div class="space-y-2">
    <button type="button" class="w-full min-h-20 py-2 flex flex-col items-center justify-center rounded-md border border-dashed gap-1"
      :class="dragging ? 'border-primary bg-accent' : 'bg-muted/30'" :aria-label="'上传 ' + name"
      @click="input?.click()" @dragover.prevent="dragging = !busy" @dragleave="dragging = false"
      @drop.prevent.stop="choose($event.dataTransfer?.files)">
      <UploadCloud class="size-5 pointer-events-none text-muted-foreground" />
      <span class="pointer-events-none">{{ uploading ? '正在上传…' : multiple ? '拖入多张图片或点击上传' : '拖入图片或点击上传' }}</span>
      <small class="text-muted-foreground pointer-events-none">{{ urls.length }}/{{ limit }} 张 · 每张 ≤ {{ config.maxMB }} MB</small>
    </button>
    <input ref="input" hidden type="file" :multiple="multiple" :accept="config.accept.join(',')" @change="pick" />
    <div v-for="(url, i) in urls" :key="i" class="flex items-center gap-2">
      <img v-if="thumbnails.has(url)" :src="thumbnails.get(url)" class="size-10 object-cover rounded" alt="参考图" />
      <span class="flex-1 truncate select-text" :title="url">{{ i + 1 }}. {{ url }}</span>
      <button type="button" @click="remove(i)">移除</button>
    </div>
    <div v-if="multiple && urls.length < limit" class="flex gap-1">
      <input v-model.trim="draft" :aria-label="name" class="min-w-0 flex-1 rounded border p-2 bg-background" placeholder="粘贴图片 URL" @keydown.enter.prevent="addUrl" />
      <button type="button" @click="addUrl">添加</button>
    </div>
    <input v-else-if="!multiple" v-model.trim="value" :aria-label="name" class="w-full rounded border p-2 bg-background" placeholder="或粘贴图片 URL" />
    <div v-if="warning" class="text-destructive">{{ warning }}</div>
  </div>
</template>
