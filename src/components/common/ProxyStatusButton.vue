<script setup lang="ts">
import { computed, ref } from 'vue'
import { Shield } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTabStore } from '@/stores/tab'
import ProxyMiniPopover from './ProxyMiniPopover.vue'

const emit = defineEmits<{ 'open-full': [] }>()
const open = ref(false)
const tabStore = useTabStore()
const iconColor = computed(() => {
  const info = tabStore.activeProxyInfo
  if (!info?.enabled || !info.applied) return 'text-gray-500'
  return info.status === 'error' ? 'text-red-500' : 'text-green-500'
})

function openSettings() {
  open.value = false
  emit('open-full')
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        variant="ghost"
        size="icon"
        class="h-5 w-5 shrink-0 rounded-sm text-muted-foreground"
        title="代理设置"
        aria-label="代理设置"
        @mousedown.prevent
      >
        <Shield
          class="w-3 h-3"
          :class="iconColor"
        />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      side="top"
      align="end"
      :side-offset="4"
      class="p-0 w-auto overflow-hidden"
    >
      <ProxyMiniPopover @open-full="openSettings" />
    </PopoverContent>
  </Popover>
</template>
