<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import type { HttpUpload } from '../../../shared/plugin-http'
import { UploadCloud } from 'lucide-vue-next'

const props = defineProps<{ name: string; config: HttpUpload; busy: boolean; uploading: boolean }>()
const emit = defineEmits<{ upload: [file: File] }>()
const value = defineModel<string>()
const input = ref<HTMLInputElement>()
const dragging = ref(false)
const thumbnail = ref('')
function clearThumbnail() {
  if (thumbnail.value) URL.revokeObjectURL(thumbnail.value)
  thumbnail.value = ''
}
onUnmounted(clearThumbnail)
let replacing = false
let previous = ''
watch([value, () => props.busy], ([url, busy], [oldUrl]) => {
  if (busy) return
  if (replacing ? previous === url : oldUrl !== url) clearThumbnail()
  replacing = false
})
function choose(file?: File) {
  dragging.value = false
  if (props.busy || !file) return
  replacing = true
  previous = value.value || ''
  clearThumbnail()
  if (props.config.accept.includes(file.type) && file.size <= props.config.maxMB * 1024 ** 2) {
    thumbnail.value = URL.createObjectURL(file)
  }
  emit('upload', file)
}
function pick() {
  choose(input.value?.files?.[0])
  if (input.value) input.value.value = ''
}
</script>

<template>
  <div class="space-y-2">
    <button type="button" class="w-full h-24 flex flex-col items-center justify-center rounded-md border border-dashed gap-1"
      :class="dragging ? 'border-primary bg-accent' : 'bg-muted/30'" :aria-label="'上传 ' + name"
      @click="input?.click()" @dragover.prevent="dragging = !busy" @dragleave="dragging = false"
      @drop.prevent.stop="choose($event.dataTransfer?.files[0])">
      <img v-if="thumbnail && (uploading || value)" :src="thumbnail" class="h-14 max-w-full object-contain pointer-events-none" alt="参考图" />
      <UploadCloud v-else class="size-5 pointer-events-none text-muted-foreground" />
      <span class="pointer-events-none">{{ uploading ? '正在上传…' : value ? '点击或拖入新图片替换' : '拖入图片或点击上传' }}</span>
      <small v-if="!value && !uploading" class="text-muted-foreground pointer-events-none">{{ config.accept.map(s => s.split('/')[1]).join(' / ') }} · ≤ {{ config.maxMB }} MB</small>
    </button>
    <input ref="input" hidden type="file" :accept="config.accept.join(',')" @change="pick" />
    <div class="flex items-center gap-2">
      <input v-model.trim="value" type="url" :aria-label="name" class="min-w-0 flex-1 rounded border p-2 bg-background" placeholder="或粘贴图片 URL" />
      <button v-if="value" type="button" @click="value = ''">移除</button>
    </div>
  </div>
</template>
