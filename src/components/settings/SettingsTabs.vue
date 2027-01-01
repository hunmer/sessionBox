<script setup lang="ts">
import { useUserAgents, userAgentPresets } from './userAgents'
import { Button } from '@/components/ui/button'
import { computed, ref, onMounted } from 'vue'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Layers3, Snowflake, RotateCcw } from 'lucide-vue-next'
import type { TabImplementation } from '../../../preload'

const api = window.api
const { saved, options } = useUserAgents()
const uaName = ref('')
const uaValue = ref('')
const duplicate = computed(() => options.value.some(item =>
  item.value === uaValue.value.trim() || item.label === uaName.value.trim()
))

function addUserAgent() {
  const label = uaName.value.trim()
  const value = uaValue.value.trim()
  if (!label || !value || duplicate.value) return
  saved.value.push({ label, value })
  uaName.value = ''
  uaValue.value = ''
}

const enabled = ref(false)
const minutes = ref(30)
const restoreLastUrl = ref(false)
const tabImplementation = ref<TabImplementation>('webview')

// 预设选项
const presets = [
  { label: '5 分钟', value: 5 },
  { label: '10 分钟', value: 10 },
  { label: '30 分钟', value: 30 },
  { label: '60 分钟', value: 60 }
]

onMounted(async () => {
  const val = await api.settings.getTabFreezeMinutes()
  minutes.value = val || 30
  enabled.value = val > 0
  restoreLastUrl.value = await api.settings.getRestoreLastUrl()
  tabImplementation.value = await api.settings.getTabImplementation()
})

async function apply() {
  const val = enabled.value ? minutes.value : 0
  await api.settings.setTabFreezeMinutes(val)
}

function toggleEnabled() {
  enabled.value = !enabled.value
  apply()
}

function selectPreset(val: number) {
  minutes.value = val
  if (enabled.value) apply()
}

function onInputBlur() {
  if (minutes.value < 1) minutes.value = 1
  if (enabled.value) apply()
}

async function toggleRestoreLastUrl() {
  restoreLastUrl.value = !restoreLastUrl.value
  await api.settings.setRestoreLastUrl(restoreLastUrl.value)
}

async function setTabImplementation(value: unknown) {
  if (value !== 'browsercontent' && value !== 'webview') return
  tabImplementation.value = value
  await api.settings.setTabImplementation(value)
}
</script>

<template>
  <h3 class="text-sm font-medium mb-3 flex items-center gap-2">
    <Layers3 class="w-4 h-4" />
    标签页实现方式
  </h3>
  <p class="text-xs text-muted-foreground mb-4">
    选择网页标签页使用的 Electron 宿主。修改后重启应用生效。
  </p>
  <Select :model-value="tabImplementation" @update:model-value="setTabImplementation">
    <SelectTrigger class="w-full mb-6">
      <SelectValue placeholder="选择标签页实现方式" />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="webview">webview</SelectItem>
      <SelectItem value="browsercontent">browsercontent</SelectItem>
    </SelectContent>
  </Select>

  <hr class="border-border mb-6" />

  <!-- 恢复上次地址 -->
  <h3 class="text-sm font-medium mb-3 flex items-center gap-2">
    <RotateCcw class="w-4 h-4" />
    恢复上次地址
  </h3>
  <p class="text-xs text-muted-foreground mb-4">
    启用后，重启应用时恢复标签页的上次浏览地址；关闭则恢复到创建时的初始地址。
  </p>
  <div class="flex items-center justify-between mb-6">
    <label class="text-xs text-muted-foreground">恢复上次浏览地址</label>
    <button
      role="switch"
      :aria-checked="restoreLastUrl"
      class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors"
      :class="restoreLastUrl ? 'bg-primary' : 'bg-input'"
      @click="toggleRestoreLastUrl"
    >
      <span
        class="pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-sm transition-transform"
        :class="restoreLastUrl ? 'translate-x-4' : 'translate-x-0'"
      />
    </button>
  </div>

  <hr class="border-border mb-6" />

  <!-- 冻结标签 -->
  <h3 class="text-sm font-medium mb-3 flex items-center gap-2">
    <Snowflake class="w-4 h-4" />
    冻结标签
  </h3>
  <p class="text-xs text-muted-foreground mb-4">
    未激活的标签页在指定时间后自动冻结，释放系统资源。冻结后点击标签可自动恢复。
  </p>

  <div class="space-y-4">
    <!-- 开关 -->
    <div class="flex items-center justify-between">
      <label class="text-xs text-muted-foreground">启用自动冻结</label>
      <button
        role="switch"
        :aria-checked="enabled"
        class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors"
        :class="enabled ? 'bg-primary' : 'bg-input'"
        @click="toggleEnabled"
      >
        <span
          class="pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-sm transition-transform"
          :class="enabled ? 'translate-x-4' : 'translate-x-0'"
        />
      </button>
    </div>

    <!-- 时间设置 -->
    <template v-if="enabled">
      <div>
        <label class="text-xs text-muted-foreground mb-2 block">未激活冻结时间</label>
        <div class="flex flex-wrap gap-2 mb-3">
          <button
            v-for="opt in presets"
            :key="opt.value"
            class="text-xs px-3 py-1.5 rounded-md border transition-colors"
            :class="minutes === opt.value
              ? 'bg-primary/10 text-primary border-primary/30 font-medium'
              : 'text-muted-foreground border-border hover:bg-muted/50'"
            @click="selectPreset(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="flex items-center gap-2">
          <Input
            v-model.number="minutes"
            type="number"
            min="1"
            class="w-24"
            @blur="onInputBlur"
          />
          <span class="text-xs text-muted-foreground">分钟</span>
        </div>
      </div>
    </template>
  </div>

  <h3 class="mt-6 mb-2 text-sm font-medium">常用 User-Agent</h3>
  <p class="mb-3 text-xs text-muted-foreground">新建或编辑标签页时可选用。添加的常用项仅保存在本机。</p>
  <div class="divide-y rounded-md border">
    <div v-for="(item, index) in options" :key="item.value" class="flex items-center gap-3 px-3 py-2">
      <div class="min-w-0 flex-1">
        <div class="text-sm truncate">{{ item.label }}</div>
        <div class="text-xs text-muted-foreground truncate select-text" :title="item.value">{{ item.value }}</div>
      </div>
      <span v-if="index < userAgentPresets.length" class="text-xs text-muted-foreground">内置</span>
      <Button v-else variant="ghost" size="sm" @click="saved.splice(index - userAgentPresets.length, 1)">删除</Button>
    </div>
  </div>
  <form class="mt-3 flex gap-2" @submit.prevent="addUserAgent">
    <Input v-model="uaName" class="w-32" placeholder="名称" maxlength="40" />
    <Input v-model="uaValue" class="min-w-0 flex-1" placeholder="User-Agent 字符串" />
    <Button type="submit" :disabled="!uaName.trim() || !uaValue.trim() || duplicate">添加</Button>
  </form>
  <p v-if="duplicate" class="mt-1 text-xs text-destructive">名称或 User-Agent 已存在</p>
</template>
