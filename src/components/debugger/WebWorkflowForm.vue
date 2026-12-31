<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { FileUp, Loader2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useContainerStore } from '@/stores/container'
import { useTabStore } from '@/stores/tab'
import type { WorkflowPreset, WorkflowResume, WorkflowStep } from '../../../shared/workflow'

interface Target { tabId: string; title: string; url: string; webContentsId: number; partition?: string }
const props = defineProps<{ tabs: Target[]; workflow: WorkflowPreset }>()
const api = window.api.debugger
const tabStore = useTabStore()
const containers = useContainerStore()
const { fields, steps, initialUrl } = props.workflow
const targetId = ref('')
const form = ref<{ reportValidity(): boolean }>()
const busy = ref(false)
const checkpoint = ref<(WorkflowResume & { page: Target })>()
const locked = computed(() => busy.value || !!checkpoint.value)
const message = ref('')
const failed = ref(false)
const stopIndex = computed(() => steps.findLastIndex(s => s.type === 'click' || (s.type === 'press' && s.key === 'Enter')))
const preview = ref(stopIndex.value >= 0)
const primaryLabel = computed(() => {
  if (checkpoint.value?.phase === 'result') return busy.value ? '正在等待结果' : '继续等待结果'
  if (busy.value) return '执行中'
  if (checkpoint.value) return `从第 ${checkpoint.value.step} 步继续`
  return preview.value ? '执行至核对处' : '完整执行'
})
const values = ref<Record<string, string | boolean | File>>(emptyValues())
const missing = computed(() => fields.some(f => f.required && (!values.value[f.key] ||
  (f.type !== 'password' && String(values.value[f.key]).trim() === ''))))

function emptyValues() {
  return Object.fromEntries(fields.filter(f => f.type !== 'file').map(f => [f.key, f.type === 'checkbox' ? false : '']))
}

function origin(url: string) {
  const parsed = URL.parse(url)
  return parsed && ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : ''
}
const site = origin(initialUrl)
const otherSites = [...new Set(steps.map(s => origin(s.url)).filter(url => url && url !== site))]
const eligible = computed(() => checkpoint.value ? [checkpoint.value.page] : props.tabs.filter(tab => !!site && origin(tab.url) === site))
const target = computed(() => eligible.value.find(tab => tab.tabId === targetId.value))
watch(eligible, list => {
  if (checkpoint.value) targetId.value = checkpoint.value.page.tabId
  else if (targetId.value && !target.value) targetId.value = ''
  else if (!targetId.value) {
    const active = list.find(tab => tab.tabId === tabStore.activeTabId)
    targetId.value = active?.tabId || (list.length === 1 ? list[0].tabId : '')
  }
}, { immediate: true })

function containerLabel(tab: Target) {
  const id = tab.partition?.replace(/^persist:container-/, '')
  return !id || id === 'default' ? '默认容器' : containers.getContainer(id)?.name || id
}

const actions = {
  navigate: '打开', move: '移动', click: '点击', fill: '填写', select: '选择', check: '勾选',
  file: '上传', press: '按键', scroll: '滚动', wait: '等待',
}
function summary(step: WorkflowStep) {
  const name = step.label || fields.find(f => f.key === step.field)?.label || step.key || step.locator?.text ||
    step.locator?.aria || (step.type === 'navigate' ? origin(step.url) : '')
  return [actions[step.type], name].filter(Boolean).join(' · ')
}

function selectFile(key: string, event: Event) {
  if (locked.value) return
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  values.value[key] = file
  input.value = ''
  // 只有明确的标题字段才使用文件名，保留用户已输入的内容。
  const title = fields.find(f => f.type === 'text' && (f.key === 'title' || f.label.endsWith('标题')))
  if (title && !values.value[title.key]) values.value[title.key] = file.name.replace(/\.[^.]+$/, '')
}

function discardCheckpoint() {
  if (busy.value || !checkpoint.value) return
  checkpoint.value = undefined
  preview.value = stopIndex.value >= 0
  failed.value = false
  message.value = '已放弃断点。再次执行会从头开始，请先核对网页，避免重复提交。'
}

async function submit() {
  const resume = checkpoint.value
  if (busy.value || !target.value || missing.value || form.value?.reportValidity() === false) return
  const page = { ...target.value }
  busy.value = true
  failed.value = false
  message.value = '正在核对目标页面'
  const id = page.webContentsId
  const off = api.onWorkflowProgress((wcId: number, progress: string) => {
    if (id === wcId) message.value = progress
  })
  try {
    const fresh = (await api.getTabs()).find(tab => tab.tabId === page.tabId && tab.webContentsId === id)
    const validSites = resume ? [site, ...otherSites] : [site]
    if (!fresh || !validSites.includes(origin(fresh.url)) || fresh.partition !== page.partition) {
      checkpoint.value = undefined
      throw Error('目标页面已变化，请核对网页后刷新并重新选择')
    }
    const args = [id, props.workflow.id, { ...values.value }, preview.value] as const
    const result = resume ? await api.runWorkflow(...args, resume.token) : await api.runWorkflow(...args)
    checkpoint.value = !result.success && result.resume ? { ...result.resume, page } : undefined
    if (!result.success) throw Error(result.message)
    toast.success(result.message)
    message.value = result.message
    values.value = emptyValues()
    preview.value = stopIndex.value >= 0
  } catch (error) {
    if (!checkpoint.value) preview.value = stopIndex.value >= 0
    failed.value = true
    message.value = error instanceof Error ? error.message : String(error)
    toast.error(message.value)
  } finally {
    off()
    busy.value = false
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col text-xs">
    <form
      ref="form"
      autocomplete="off"
      class="min-h-0 flex-1 overflow-y-auto"
      @submit.prevent
    >
      <fieldset
        :disabled="locked"
        class="min-w-0 space-y-4 p-3"
      >
        <div class="space-y-1.5">
          <label
            for="workflow-target"
            class="flex gap-2 font-medium"
          >
            执行页面 <span
              class="min-w-0 flex-1 truncate text-right text-muted-foreground"
              :title="site"
            >{{ site }}</span>
          </label>
          <select
            id="workflow-target"
            v-model="targetId"
            required
            class="h-9 w-full truncate rounded-md border bg-background px-2"
          >
            <option
              disabled
              value=""
            >
              请选择目标页面
            </option>
            <option
              v-for="tab in eligible"
              :key="tab.tabId"
              :value="tab.tabId"
            >
              {{ containerLabel(tab) }} · {{ tab.title }}
            </option>
          </select>
          <p class="leading-5 text-muted-foreground">
            {{ eligible.length ? '执行前请核对页面和登录账号。' : '请先打开此网站，登录后点击面板右上方刷新。' }}
          </p>
          <p
            v-if="otherSites.length"
            class="break-all leading-5 text-amber-700 dark:text-amber-400"
          >
            此流程还会访问 {{ otherSites.join('、') }}
          </p>
        </div>

        <details class="rounded-md border px-2.5 py-2">
          <summary class="cursor-pointer font-medium">
            流程预览 · {{ steps.length }} 步
          </summary>
          <ol class="mt-2 list-decimal space-y-1.5 pl-5">
            <li
              v-for="(step, index) in steps"
              :key="step.id"
              class="break-words"
              :class="index === stopIndex && preview && 'text-primary'"
            >
              {{ summary(step) }}{{ step.optional ? '（可选）' : '' }}
            </li>
          </ol>
        </details>

        <div
          v-for="(field, index) in fields"
          :key="field.key"
          class="space-y-1.5"
        >
          <label
            :for="'workflow-' + index"
            class="flex items-center gap-1.5 break-words font-medium"
          >
            <Checkbox
              v-if="field.type === 'checkbox'"
              :id="'workflow-' + index"
              :model-value="values[field.key] === true"
              :disabled="locked"
              @update:model-value="values[field.key] = $event === true"
            />
            <span class="min-w-0">{{ field.label }}<span
              v-if="field.required"
              class="ml-1 text-destructive"
            >*</span></span>
          </label>
          <label
            v-if="field.type === 'file'"
            class="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-3 hover:bg-muted/50 focus-within:ring-2 focus-within:ring-ring"
          >
            <input
              :id="'workflow-' + index"
              type="file"
              class="sr-only"
              :accept="field.accept"
              @change="selectFile(field.key, $event)"
            >
            <FileUp class="size-4 shrink-0 text-primary" />
            <span class="min-w-0 flex-1 truncate">{{ (values[field.key] as File)?.name || '选择本机文件' }}</span>
            <span
              v-if="!locked"
              class="text-primary"
            >{{ values[field.key] ? '更换' : '选择' }}</span>
          </label>
          <select
            v-else-if="field.type === 'select'"
            :id="'workflow-' + index"
            v-model="values[field.key]"
            :required="field.required"
            class="h-9 w-full truncate rounded-md border bg-background px-2"
          >
            <option
              value=""
              :disabled="field.required"
            >
              {{ field.placeholder || '请选择' }}
            </option>
            <option
              v-for="option in field.options"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
          <Textarea
            v-else-if="field.type === 'textarea'"
            :id="'workflow-' + index"
            :model-value="String(values[field.key])"
            :required="field.required"
            :placeholder="field.placeholder"
            class="max-h-44 text-xs"
            @update:model-value="values[field.key] = String($event)"
          />
          <Input
            v-else-if="field.type !== 'checkbox'"
            :id="'workflow-' + index"
            :model-value="String(values[field.key])"
            :type="field.type"
            :required="field.required"
            :placeholder="field.placeholder"
            class="text-xs"
            :step="field.type === 'number' ? 'any' : undefined"
            :autocomplete="field.type === 'password' ? 'new-password' : 'off'"
            @update:model-value="values[field.key] = String($event)"
          />
        </div>
      </fieldset>
    </form>

    <footer class="shrink-0 space-y-2 border-t p-3">
      <label
        v-if="stopIndex >= 0"
        class="flex cursor-pointer items-center gap-2"
      >
        <Checkbox
          :model-value="preview"
          :disabled="locked"
          @update:model-value="preview = $event === true"
        />
        在第 {{ stopIndex + 1 }} 步前停下核对
      </label>
      <p
        v-if="checkpoint"
        class="break-words leading-5 text-muted-foreground"
      >
        {{ checkpoint.phase === 'result' ? '提交结果待确认。继续等待只查询结果，请勿关闭页面或重复提交。' : '继续时沿用当前表单，跳过已完成的步骤。' }}
      </p>
      <p
        v-else-if="!busy && preview"
        class="break-words leading-5 text-muted-foreground"
      >
        将停在「{{ summary(steps[stopIndex]) }}」前。此前的操作仍会执行，可能上传或提交数据。
      </p>
      <p
        v-else-if="!busy"
        class="leading-5 text-muted-foreground"
      >
        将执行全部步骤，可能上传、提交或发布内容。
      </p>
      <p
        v-if="message"
        role="status"
        class="break-words leading-5"
        :class="failed ? 'text-destructive' : 'text-muted-foreground'"
      >
        {{ message }}
      </p>
      <Button
        class="w-full"
        :disabled="busy || !target || missing"
        @click="submit"
      >
        <Loader2
          v-if="busy"
          class="size-4 animate-spin"
        />
        {{ primaryLabel }}
      </Button>
      <Button
        v-if="checkpoint && !busy"
        class="w-full"
        variant="outline"
        @click="discardCheckpoint"
      >
        放弃断点并解锁表单
      </Button>
    </footer>
  </div>
</template>
