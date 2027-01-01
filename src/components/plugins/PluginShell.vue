<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { Blocks, ChevronDown, Menu } from 'lucide-vue-next'
import PluginAccount from './PluginAccount.vue'
import { Button } from '@/components/ui/button'

const query = new URLSearchParams(location.search)
const pluginId = query.get('pluginId') || ''
const name = query.get('name') || '插件'
const version = query.get('version')
const icon = ref<string | null>(null)
const failed = ref(false)
document.title = name + ' · SessionBox'
void window.api.plugin.getIcon(pluginId).then(data => { icon.value = data })
const stop = window.api.on('plugin-load-status', ok => { failed.value = !ok })
onUnmounted(stop)

function showMenu() {
  void window.api.plugin.showMenu()
}
</script>

<template>
  <header class="flex h-[52px] items-center gap-3 border-b bg-background px-4 text-foreground">
    <img v-if="icon" :src="icon" alt="" class="size-7 rounded-md object-contain" />
    <Blocks v-else class="size-6 text-muted-foreground" />
    <h1 class="truncate text-sm font-semibold">{{ name }}</h1>
    <span v-if="version" class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">v{{ version }}</span>
    <span v-if="failed" class="text-xs text-destructive">页面加载失败，请从插件菜单刷新</span>
    <PluginAccount class="ml-auto" :plugin-id="pluginId" />
    <Button variant="outline" size="sm" class="gap-2" aria-haspopup="menu" @click="showMenu">
      <Menu class="size-4" />插件菜单<ChevronDown class="size-3" />
    </Button>
  </header>
</template>
