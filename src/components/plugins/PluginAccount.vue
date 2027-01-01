<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { RefreshCw, UserRound } from 'lucide-vue-next'
import type { PluginAccountState } from '../../../shared/plugin-http'

const props = defineProps<{ pluginId: string; disabled?: boolean }>()
const emit = defineEmits<{ change: [state: PluginAccountState | null] }>()
const state = ref<PluginAccountState | null>(null)
const busy = ref(false)
const error = ref('')
let disposed = false
function update(account: PluginAccountState | null) {
  state.value = account
  error.value = ''
  emit('change', account)
}
async function refresh(choice?: string) {
  if (busy.value || !props.pluginId) return
  busy.value = true
  try {
    const account = await window.api.plugin.account(props.pluginId, choice)
    if (!disposed) update(account)
  } catch (e) {
    error.value = String(e)
  } finally { busy.value = false }
}
function focus() { void refresh() }
const stop = window.api.on('plugin-account', (id, account) => {
  if (props.pluginId === id) update(account as PluginAccountState | null)
})
onMounted(() => {
  focus()
  window.addEventListener('focus', focus)
})
onUnmounted(() => {
  disposed = true
  stop()
  window.removeEventListener('focus', focus)
})
</script>

<template>
  <div v-if="state || error" class="flex min-w-0 items-center gap-2 text-xs">
    <UserRound class="size-4 shrink-0 text-muted-foreground" />
    <select v-if="state" class="min-w-0 max-w-[230px] truncate rounded-md border bg-background px-2 py-1.5"
      aria-label="当前账号" :value="state.selected" :disabled="busy || disabled"
      @change="refresh(($event.target as HTMLSelectElement).value)">
      <option value="">{{ !state.selected && state.activeLabel ? '自动 · ' + state.activeLabel : state.pages.length ? '自动选择' : '暂无匹配页面' }}</option>
      <option v-if="state.selected && !state.pages.some(p => p.value === state?.selected)" :value="state.selected" disabled>页面已失效</option>
      <option v-for="page in state.pages" :key="page.value" :value="page.value">{{ page.label }}</option>
    </select>
    <button type="button" title="刷新账号页面" :disabled="busy || disabled" @click="refresh()">
      <RefreshCw class="size-3.5" :class="{ 'animate-spin': busy }" />
    </button>
    <span v-if="error || state?.error" class="truncate text-destructive" :title="error || state?.error">{{ error || state?.error }}</span>
  </div>
</template>
