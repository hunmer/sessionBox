<script setup lang="ts">
import { ref, watch } from 'vue'
import { accountDetails } from '@/lib/http-preview'

const props = defineProps<{ pluginId: string; page: string; revision: number }>()
const details = ref<string[]>([])
watch(() => [props.pluginId, props.page, props.revision], async (_, __, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  details.value = ['正在查询账号…']
  try {
    const data = await window.api.plugin.httpAccount(props.pluginId, props.page)
    if (active) details.value = data ? accountDetails(data) : []
  } catch {
    if (active) details.value = ['账号信息暂不可用']
  }
}, { immediate: true })
</script>
<template>
  <div v-if="details.length" class="flex flex-wrap gap-x-6 gap-y-1 border-b bg-muted/30 px-5 py-2 text-xs tabular-nums">
    <span v-for="item in details" :key="item">{{ item }}</span>
  </div>
</template>
