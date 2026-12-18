<script setup lang="ts">
import { Plus, ChevronDown } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import TabList from './TabList.vue'
import TabLayoutMenu from './TabLayoutMenu.vue'
import NewTabDialog from './NewTabDialog.vue'
import TabItem from './TabItem.vue'
import { useTabStore } from '@/stores/tab'
import type { Page } from '@/types'

const tabStore = useTabStore()
const showAddDialog = defineModel<boolean>('showAddDialog')

defineProps<{
  immersiveMode?: boolean
}>()

const emit = defineEmits<{
  'update:immersive-mode': [value: boolean]
}>()

function handleAddAccount(page: Page) {
  tabStore.createTab(page.id)
}

function handleNavigateUrl(url: string) {
  tabStore.createTabForSite(url)
}
</script>

<template>
  <div class="flex flex-col h-full bg-card/30">
    <TabList
      v-slot="{ tab, collapsed, toggle, count }"
      vertical
    >
      <div
        v-if="tab.isGroupStart"
        class="flex items-center gap-1.5 px-2 pt-1.5 pb-0.5 select-none cursor-pointer"
        @click.stop="toggle()"
      >
        <!-- 垂直布局下分组向下展开：折叠朝下、展开朝上 -->
        <ChevronDown
          class="w-3 h-3 flex-shrink-0 transition-transform text-muted-foreground"
          :class="!collapsed && 'rotate-180'"
        />
        <span
          class="text-[10px] font-medium px-1.5 py-0.5 rounded-md"
          :style="tab.groupColor
            ? { backgroundColor: tab.groupColor + '22', color: tab.groupColor, borderBottom: `2px solid ${tab.groupColor}` }
            : {}"
          :class="!tab.groupColor && 'bg-muted text-muted-foreground'"
        >
          {{ tab.groupName }}
        </span>
        <span
          v-if="collapsed"
          class="text-[9px] px-1.5 rounded-full bg-muted text-muted-foreground"
        >
          {{ count }}
        </span>
      </div>
      <TabItem
        v-if="!collapsed"
        :tab="tab"
        vertical
        :group-color="tab.groupColor"
      />
    </TabList>

    <!-- 底部操作区 -->
    <div class="flex items-center gap-1 p-1.5 border-t border-border flex-shrink-0">
      <Button
        variant="ghost"
        size="icon-sm"
        class="h-7 w-7 rounded-full"
        @click="showAddDialog = true"
      >
        <Plus class="w-3.5 h-3.5" />
      </Button>
      <div class="flex-1" />
      <TabLayoutMenu
        direction="vertical"
        :immersive-mode="immersiveMode"
        @update:immersive-mode="emit('update:immersive-mode', $event)"
      />
    </div>

    <NewTabDialog
      :open="showAddDialog"
      @update:open="showAddDialog = $event"
      @select="handleAddAccount"
      @navigate="handleNavigateUrl"
    />
  </div>
</template>
