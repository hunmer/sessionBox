<script setup lang="ts">
import { onMounted, reactive, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { useNotification } from '@/composables/useNotification'
import { usePluginStore } from '@/stores/plugin'
import type { PluginMeta } from '@/types'

const pluginStore = usePluginStore()
const notify = useNotification()
const icons = reactive(new WeakMap<PluginMeta, string | null>())

onMounted(async () => {
  if (pluginStore.isLoading || pluginStore.plugins.length) return
  try {
    await pluginStore.init()
  } catch {
    notify.error('加载插件列表失败')
  }
})

watch(() => pluginStore.enabledPlugins, (plugins) => {
  for (const plugin of plugins) {
    if (icons.has(plugin)) continue
    icons.set(plugin, null)
    pluginStore.loadIcon(plugin.id)
      .then(icon => icons.set(plugin, icon))
      .catch(() => { /* 无图标时显示插件名称首字 */ })
  }
}, { immediate: true })

async function openDefault(pluginId: string) {
  try {
    await window.api.plugin.openDefault(pluginId)
  } catch (err) {
    notify.error(`打开插件失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}
</script>

<template>
  <div
    v-for="plugin in pluginStore.enabledPlugins"
    :key="plugin.id"
    :title="plugin.defaultBehavior ? plugin.name : plugin.name + '（无默认界面）'"
  >
    <Button
      variant="ghost"
      size="icon"
      class="h-8 w-8"
      :aria-label="plugin.name"
      :disabled="!plugin.defaultBehavior"
      @click="openDefault(plugin.id)"
    >
      <img
        v-if="icons.get(plugin)"
        :src="icons.get(plugin)!"
        class="h-5 w-5 object-contain"
        alt=""
        @error="icons.set(plugin, null)"
      >
      <span
        v-else
        class="text-xs font-medium"
      >{{ plugin.name.charAt(0) }}</span>
    </Button>
  </div>
</template>
