<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import type { HttpParam, HttpOption } from '../../../shared/plugin-http'

const props = defineProps<{
  pluginId: string
  route: string
  field: HttpParam
  page?: string
  authorization?: string
  revision?: number
}>()
const value = defineModel<string>()
const options = ref<HttpOption[]>([])
const loading = ref(false)
const error = ref('')
let sequence = 0

async function refresh() {
  const request = ++sequence
  loading.value = true
  error.value = ''
  try {
    const rows = await window.api.plugin.httpOptions({
      pluginId: props.pluginId, route: props.route, name: props.field.name,
      page: props.page, authorization: props.authorization
    })
    if (request !== sequence) return
    options.value = rows
    if (!rows.some(item => item.value === value.value)) {
      const previous = value.value
      value.value = rows[0]?.value || ''
      if (previous && !value.value) error.value = '原选项已不可用，请重新选择'
    }
  } catch (e) {
    if (request === sequence) error.value = String(e).split('Error: ').pop() || '加载失败'
  } finally {
    if (request === sequence) loading.value = false
  }
}

watch([() => props.page, () => props.revision], ([page], [previous]) => {
  if (previous !== undefined && previous !== page) {
    options.value = []
  }
  void refresh()
}, { immediate: true })
onUnmounted(() => { sequence++ })
</script>

<template>
  <div>
    <div class="flex items-center gap-2">
      <select v-model="value" :aria-label="field.description || field.name" :disabled="loading"
        class="w-full min-w-0 rounded-md border bg-background px-2 py-1.5">
        <option value="">{{ loading ? '加载中…' : field.required ? '请选择' : '自动选择' }}</option>
        <option v-if="value && !options.some(o => o.value === value)" :value="value">{{ value }}</option>
        <option v-for="item in options" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
      <button type="button" :disabled="loading" class="p-1 hover:text-primary" title="刷新选项" aria-label="刷新选项" @click="refresh">
        <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
      </button>
    </div>
    <p v-if="error" class="mt-1 text-destructive">{{ error }}</p>
    <p v-else-if="!loading && !options.length" class="mt-1 text-muted-foreground">
      {{ field.options?.source === 'pages' ? '未找到对应站点的页面，请在 SessionBox 添加页面后刷新。' : '暂无可用选项，请检查账号后刷新。' }}
    </p>
  </div>
</template>
