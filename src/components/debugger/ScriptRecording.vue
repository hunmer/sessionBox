<script setup lang="ts">
import { computed, ref } from 'vue'
import { Play } from 'lucide-vue-next'
import { useTabStore } from '@/stores/tab'
import BrowserViewPicker from '@/components/chat/BrowserViewPicker.vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const props = defineProps<{
  script: { id: string; origin: string; code: string; keys: string[]; verify?: string }
  disabled: boolean
}>()
const tabs = useTabStore()
const target = ref<string | null>(null)
const tab = computed(() => target.value ? tabs.tabs.find(item => item.id === target.value) : tabs.activeTab)
const matches = computed(() => URL.parse(tab.value?.url || '')?.origin === props.script.origin)
const params = ref(JSON.stringify(Object.fromEntries(props.script.keys.map(key => [key, ''])), null, 2))
const busy = ref(false)
const output = ref('')
const error = ref('')
const status = ref('')

async function play() {
  if (!tab.value || !matches.value || busy.value || props.disabled) return
  error.value = output.value = status.value = ''
  let data
  try { data = JSON.parse(params.value) }
  catch { error.value = '请检查 JSON 参数格式'; return }
  busy.value = true
  try {
    const response = await window.api.debugger.runScriptRecording(tab.value.id, props.script.id, data)
    if (response.result !== undefined) output.value = JSON.stringify(response.result, null, 2)
    if (!response.success) error.value = response.error || '执行失败'
    else status.value = response.checked ? '校验通过' : '执行完成，未设置校验条件'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '执行失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
    <BrowserViewPicker v-model="target" exclude-internal trigger-class="h-9 w-full" />
    <p class="break-all text-muted-foreground">仅在 {{ script.origin }} 执行。请先核对脚本和目标标签页。</p>
    <details class="rounded-md border p-2">
      <summary class="cursor-pointer font-medium">查看 JavaScript</summary>
      <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all">{{ script.code }}</pre>
    </details>
    <div v-if="script.verify" class="space-y-1">
      <p class="font-medium">校验条件</p>
      <code class="block break-all text-muted-foreground">{{ script.verify }}</code>
    </div>
    <label class="block space-y-1">
      <span class="font-medium">JSON 参数</span>
      <Textarea v-model="params" class="min-h-24 font-mono text-xs" spellcheck="false" :disabled="busy" />
    </label>
    <Button class="w-full" :disabled="busy || disabled || !matches" @click="play">
      <Play class="size-4" />{{ disabled ? '录制已禁用' : busy ? '执行中…' : matches ? '执行脚本' : '请选择同源标签页' }}
    </Button>
    <p v-if="error" role="alert" class="break-all text-destructive">{{ error }}</p>
    <p v-if="status" role="status" class="font-medium">{{ status }}</p>
    <pre v-if="output" class="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2">{{ output }}</pre>
  </div>
</template>
