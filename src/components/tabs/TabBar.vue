<script setup lang="ts">
import { ref, computed } from 'vue'
import { Plus, Minus, Square, X, Copy, PanelLeftClose, PanelLeftOpen, ChevronRight, ArrowLeft, ArrowRight } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import TabList from './TabList.vue'
import TabLayoutMenu from './TabLayoutMenu.vue'
import NewTabDialog from './NewTabDialog.vue'
import TabItem from './TabItem.vue'
import { useTabStore } from '@/stores/tab'
import type { Page } from '@/types'

defineProps<{
  isMaximized: boolean
  immersiveMode: boolean
  sidebarCollapsed: boolean
}>()

defineEmits<{
  'toggle-sidebar': []
  'update:immersive-mode': [value: boolean]
}>()

const tabStore = useTabStore()
const showAddDialog = ref(false)

// 导航状态（后退/前进/加载中）
const navState = computed(() => tabStore.activeNavState)

function goBack() {
  if (tabStore.activeTabId) tabStore.goBack(tabStore.activeTabId)
}

function goForward() {
  if (tabStore.activeTabId) tabStore.goForward(tabStore.activeTabId)
}

const windowApi = () => window.api

function minimizeWindow() {
  windowApi()?.window.minimize()
}

function maximizeWindow() {
  windowApi()?.window.maximize()
}

function closeWindow() {
  windowApi()?.window.close()
}

function handleAddAccount(page: Page) {
  tabStore.createTab(page.id)
}

function handleNavigateUrl(url: string) {
  tabStore.createTabForSite(url)
}
</script>

<template>
  <div class="flex items-center h-[42px] px-2 gap-1 bg-card/30 border-b border-border">
    <!-- 切换侧边栏按钮 -->
    <Button
      variant="ghost"
      size="icon-sm"
      class="h-7 w-7 flex-shrink-0 rounded-full"
      @click="$emit('toggle-sidebar')"
    >
      <PanelLeftOpen
        v-if="sidebarCollapsed"
        class="w-3.5 h-3.5"
      />
      <PanelLeftClose
        v-else
        class="w-3.5 h-3.5"
      />
    </Button>

    <!-- 后退 -->
    <Button
      variant="ghost"
      size="icon-sm"
      class="h-7 w-7 flex-shrink-0 rounded-full"
      :disabled="!navState.canGoBack"
      @click="goBack"
    >
      <ArrowLeft class="w-3.5 h-3.5" />
    </Button>

    <!-- 前进 -->
    <Button
      variant="ghost"
      size="icon-sm"
      class="h-7 w-7 flex-shrink-0 rounded-full"
      :disabled="!navState.canGoForward"
      @click="goForward"
    >
      <ArrowRight class="w-3.5 h-3.5" />
    </Button>

    <TabList
      v-if="tabStore.tabLayout === 'horizontal'"
      v-slot="{ tab, collapsed, toggle, count }"
    >
      <span
        v-if="tab.isGroupStart"
        class="flex-shrink-0 flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-medium rounded-md select-none cursor-pointer"
        :style="tab.groupColor
          ? { backgroundColor: tab.groupColor + '22', color: tab.groupColor, borderBottom: `2px solid ${tab.groupColor}` }
          : {}"
        :class="!tab.groupColor && 'bg-muted text-muted-foreground'"
        @click.stop="toggle()"
      >
        <!-- 水平布局下分组向右展开：折叠朝右、展开朝下；垂直布局的箭头语义见 TabBarVertical -->
        <ChevronRight
          class="w-2.5 h-2.5 transition-transform"
          :class="!collapsed && 'rotate-90'"
        />
        {{ tab.groupName }}
        <span
          v-if="collapsed"
          class="text-[8px] opacity-60"
        >
          {{ count }}
        </span>
      </span>
      <TabItem
        v-if="!collapsed"
        :tab="tab"
        :group-color="tab.groupColor"
      />
    </TabList>

    <!-- 弹性占位（垂直布局下撑开宽度，使控制按钮靠右） -->
    <div
      v-if="tabStore.tabLayout === 'vertical'"
      class="flex-1"
    />

    <template v-if="tabStore.tabLayout === 'horizontal'">
      <!-- 新建标签按钮 -->
      <Button
        variant="ghost"
        size="icon-sm"
        class="h-7 w-7 flex-shrink-0 rounded-full"
        @click="showAddDialog = true"
      >
        <Plus class="w-3.5 h-3.5" />
      </Button>
      <NewTabDialog
        :open="showAddDialog"
        @update:open="showAddDialog = $event"
        @select="handleAddAccount"
        @navigate="handleNavigateUrl"
      />

      <!-- 更多选项（分屏/沉浸模式已合并至菜单） -->
      <TabLayoutMenu
        direction="horizontal"
        :immersive-mode="immersiveMode"
        @update:immersive-mode="$emit('update:immersive-mode', $event)"
      />
    </template>

    <!-- 窗口控制按钮 -->
    <div class="flex items-center gap-1.5 flex-shrink-0">
      <Button
        variant="ghost"
        size="icon"
        class="h-7 w-7 rounded-full hover:bg-secondary"
        @click="minimizeWindow()"
      >
        <Minus class="w-3 h-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="h-7 w-7 rounded-full hover:bg-secondary"
        @click="maximizeWindow()"
      >
        <Copy
          v-if="isMaximized"
          class="w-3 h-3"
        />
        <Square
          v-else
          class="w-2.5 h-2.5"
        />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="h-7 w-7 rounded-full hover:bg-red-500/80 hover:text-white"
        @click="closeWindow()"
      >
        <X class="w-3.5 h-3.5" />
      </Button>
    </div>
  </div>
</template>
