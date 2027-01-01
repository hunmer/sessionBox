<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, ChevronDown, Monitor, RotateCcw, RotateCw, Smartphone, Tablet } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { useIpcEvent } from '@/composables/useIpc'
import { deviceProfiles, type DeviceKind, type DeviceSize, type DeviceState } from '../../../shared/device-profiles'

const props = defineProps<{ tabId: string }>()
const groups = [
  { kind: 'phone', name: '手机', icon: Smartphone },
  { kind: 'tablet', name: '平板', icon: Tablet },
  { kind: 'desktop', name: '电脑', icon: Monitor }
] as const
const device = ref<DeviceState | null>(null)
const busy = ref(false)
const open = ref(false)
const group = ref<DeviceKind>('phone')
const current = computed(() => groups.find(g => g.kind === device.value?.kind) ?? groups[2])
const models = computed(() => deviceProfiles.filter(item => item.kind === group.value))
const name = computed(() => deviceProfiles.find(item => item.id === device.value?.id)?.name
  ?? (device.value?.id === 'custom' ? '自定义电脑' : current.value.name))
const title = computed(() => `${name.value} · 左键切换到${current.value.kind === 'desktop' ? '手机' : '桌面'}，右键选择设备`)
watch(open, value => {
  if (value) group.value = device.value?.kind ?? 'phone'
})

const width = ref<number | ''>('')
const height = ref<number | ''>('')
watch([open, () => device.value?.width, () => device.value?.height], () => {
  width.value = device.value?.width ?? ''
  height.value = device.value?.height ?? ''
})

function applySize() {
  if (width.value && height.value) void update({ custom: { width: width.value, height: height.value } })
}

async function update(action?: string | boolean | { custom: DeviceSize }) {
  if (busy.value) return
  busy.value = true
  try {
    const api = window.api.tab
    if (action === undefined) {
      device.value = await api.getDevice(props.tabId)
    } else if (typeof action === 'string' && action !== 'rotate') {
      device.value = await api.selectDevice(props.tabId, action)
      open.value = false
    } else {
      device.value = await api.resizeDevice(props.tabId, action)
      if (typeof action === 'boolean') open.value = false
    }
  } catch {
    toast.error('设备设置失败，请等待网页加载后重试')
  } finally {
    busy.value = false
  }
}
void update()
useIpcEvent('tab:phone-frame', payload => {
  const frame = payload as { tabId: string; device: DeviceState | null }
  if (frame.tabId === props.tabId) device.value = frame.device
})
</script>

<template>
  <div class="flex shrink-0 items-center" @contextmenu.stop.prevent="open = true">
    <Button variant="ghost" size="icon" class="h-5 w-5 rounded-sm"
      :class="device ? 'text-primary' : 'text-muted-foreground'"
      :title="title" :aria-label="title" :disabled="busy" @mousedown.prevent @click="update('toggle')">
      <component :is="current.icon" class="size-3.5" />
    </Button>
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <Button variant="ghost" size="icon" class="h-5 w-4 rounded-sm" title="选择设备" aria-label="选择设备">
          <ChevronDown class="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" class="w-72 p-2 max-h-[80vh] overflow-y-auto">
        <div class="flex items-center justify-between px-2 py-1.5 text-xs">
          <strong>{{ device ? name : '原始窗口' }}</strong>
          <span v-if="device" class="text-muted-foreground tabular-nums">{{ device.width }} × {{ device.height }}</span>
        </div>
        <form class="mb-2 flex items-center gap-1 px-1" @submit.prevent="applySize">
          <input v-model.number="width" type="number" min="200" max="4096" required
            class="h-7 w-0 flex-1 rounded border bg-transparent px-1.5 text-xs tabular-nums"
            aria-label="屏幕宽度（像素）" placeholder="宽" title="宽度（200–4096 像素）" />
          <span class="text-xs text-muted-foreground">×</span>
          <input v-model.number="height" type="number" min="200" max="4096" required
            class="h-7 w-0 flex-1 rounded border bg-transparent px-1.5 text-xs tabular-nums"
            aria-label="屏幕高度（像素）" placeholder="高" title="高度（200–4096 像素）" />
          <Button type="button" variant="outline" size="icon" class="size-7" :disabled="busy"
            title="切换横竖屏（交换宽高）" aria-label="切换横竖屏" @click="update('rotate')">
            <RotateCw class="size-3.5" />
          </Button>
          <Button type="submit" size="sm" class="h-7 px-2 text-xs" :disabled="busy">应用</Button>
        </form>
        <div class="my-1 flex rounded-md bg-muted p-1">
          <button v-for="g in groups" :key="g.kind" :aria-pressed="group === g.kind"
            class="flex flex-1 items-center justify-center gap-1 rounded py-1 text-xs"
            :class="group === g.kind ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'"
            @click="group = g.kind">
            <component :is="g.icon" class="size-3.5" />{{ g.name }}
          </button>
        </div>
        <button v-for="model in models" :key="model.id" :disabled="busy"
          class="flex w-full items-center gap-1 rounded px-2 py-2 text-xs hover:bg-accent"
          @click="update(model.id)">
          <Check class="size-3 text-primary" :class="{ invisible: device?.id !== model.id }" />
          {{ model.name }}
          <span class="ml-auto tabular-nums text-muted-foreground">{{ model.width }} × {{ model.height }}</span>
        </button>
        <label class="mt-1 flex items-center justify-between border-t px-2 py-2 text-xs">
          允许拖动四边调整大小
          <Switch :model-value="!!device?.resizable" :disabled="busy" @update:model-value="update" />
        </label>
        <button class="flex w-full items-center gap-2 rounded p-2 text-xs hover:bg-accent" :disabled="busy" @click="update('reset')">
          <RotateCcw class="size-3.5" />恢复原始设置
        </button>
      </PopoverContent>
    </Popover>
  </div>
</template>
