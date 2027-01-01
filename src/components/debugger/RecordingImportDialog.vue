<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, Globe } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useIpcEvent } from '@/composables/useIpc'
import { refreshRecordings } from './recordings'

interface ImportPreview {
  id: string
  name: string
  site: string
  steps: { type: string; target: string; site: string }[]
}

const actions: Record<string, string> = {
  navigate: '打开网页', click: '点击', input: '输入', change: '修改', scroll: '滚动',
  keydown: '按键', hover: '悬停', file: '选择文件', move: '移动鼠标', fill: '填写',
  select: '选择', check: '勾选', press: '按键', wait: '等待',
}
const queue = ref<ImportPreview[]>([])
const preview = computed(() => queue.value[0])
const expanded = ref(false)
const submitting = ref(false)

useIpcEvent('recording:preview', data => queue.value.push(data as ImportPreview))
useIpcEvent('recording:import-error', message => toast.error(String(message)))
useIpcEvent('recording:imported', name => {
  toast.success(`已导入“${name}”`)
  void refreshRecordings().catch(() => toast.error('列表刷新失败，请重新打开管理中心'))
})

async function respond(accepted: boolean) {
  if (!preview.value || submitting.value) return
  submitting.value = true
  try {
    await window.api.debugger.resolveRecordingImport(preview.value.id, accepted)
    expanded.value = false
    queue.value.shift()
  } catch {
    toast.error('提交失败，请重试')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Dialog :open="!!preview" @update:open="!$event && respond(false)">
    <DialogContent v-if="preview" :key="preview.id" class="max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>确认导入录制？</DialogTitle>
        <DialogDescription>请仅导入来自可信来源的录制。导入后不会自动执行。</DialogDescription>
      </DialogHeader>
      <div class="min-w-0 rounded-lg border text-sm">
        <div class="space-y-1.5 p-4">
          <h3 class="break-all font-medium"><bdi>{{ preview.name }}</bdi></h3>
          <div class="flex items-center gap-2 break-all text-muted-foreground">
            <Globe class="size-4 shrink-0" />{{ preview.site }}
          </div>
        </div>
        <button type="button" class="flex w-full items-center justify-between border-t px-4 py-3 hover:bg-muted/50"
          :aria-expanded="expanded" aria-controls="recording-step-preview" @click="expanded = !expanded">
          <span>步骤预览（{{ preview.steps.length }} 步）</span>
          <ChevronDown class="size-4 transition-transform" :class="{ 'rotate-180': expanded }" />
        </button>
        <ol v-if="expanded" id="recording-step-preview" class="max-h-[38vh] divide-y overflow-y-auto border-t bg-muted/30">
          <li v-for="(step, index) in preview.steps" :key="index" class="flex items-start gap-3 px-4 py-2.5">
            <span class="min-w-5 text-right text-xs leading-5 tabular-nums text-muted-foreground">{{ index + 1 }}</span>
            <div class="min-w-0 break-all">
              <span class="font-medium">{{ actions[step.type] }}</span>
              <bdi v-if="step.target" class="ml-2">{{ step.target }}</bdi>
              <p v-if="step.site" class="mt-0.5 text-xs text-muted-foreground">{{ step.site }}</p>
            </div>
          </li>
        </ol>
      </div>
      <DialogFooter>
        <Button variant="outline" :disabled="submitting" @click="respond(false)">取消</Button>
        <Button :disabled="submitting" @click="respond(true)">确认导入</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
