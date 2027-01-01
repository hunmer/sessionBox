<script setup lang="ts">
import {
  PanelTop,
  PanelLeft,
  FolderOpen,
  User,
  Bookmark,
  Check,
  MoreHorizontal,
  MoreVertical,
  Columns2,
  EyeOff,
  Tags,
  Layers,
  Palette,
  Image,
  Globe
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTabStore, type TabGroupMode } from '@/stores/tab'
import SplitMenuContent from './SplitMenuContent.vue'

const props = defineProps<{
  direction: 'horizontal' | 'vertical'
  immersiveMode?: boolean
}>()

const emit = defineEmits<{
  'update:immersive-mode': [value: boolean]
}>()

const tabStore = useTabStore()

function toggleImmersiveMode() {
  emit('update:immersive-mode', !props.immersiveMode)
}

function setGroupMode(mode: TabGroupMode) {
  tabStore.setTabGroupMode(tabStore.tabGroupMode === mode ? 'none' : mode)
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        variant="ghost"
        size="icon-sm"
        class="h-7 w-7 rounded-full"
        :class="{ 'flex-shrink-0': direction === 'horizontal' }"
      >
        <MoreHorizontal
          v-if="direction === 'horizontal'"
          class="w-3.5 h-3.5"
        />
        <MoreVertical
          v-else
          class="w-3.5 h-3.5"
        />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      class="w-48"
    >
      <DropdownMenuSub>
        <DropdownMenuSubTrigger class="cursor-pointer">
          <Columns2 class="size-4 mr-2" />
          <span class="flex-1">分屏</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="w-48">
          <SplitMenuContent />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger class="cursor-pointer">
          <PanelLeft class="size-4 mr-2" />
          <span class="flex-1">标签布局</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="min-w-[150px]">
          <DropdownMenuItem
            class="cursor-pointer"
            @click="tabStore.setTabLayout('horizontal')"
          >
            <PanelTop class="size-4 mr-2" />
            <span class="flex-1">横向</span>
            <Check
              v-if="tabStore.tabLayout === 'horizontal'"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="tabStore.setTabLayout('vertical')"
          >
            <PanelLeft class="size-4 mr-2" />
            <span class="flex-1">纵向</span>
            <Check
              v-if="tabStore.tabLayout === 'vertical'"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger class="cursor-pointer">
          <Layers class="size-4 mr-2" />
          <span class="flex-1">标签分组</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="min-w-[170px]">
          <DropdownMenuItem
            class="cursor-pointer"
            @click="setGroupMode('group')"
          >
            <FolderOpen class="size-4 mr-2" />
            <span class="flex-1">按分组名称分组</span>
            <Check
              v-if="tabStore.tabGroupMode === 'group'"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="setGroupMode('account')"
          >
            <User class="size-4 mr-2" />
            <span class="flex-1">按容器名称分组</span>
            <Check
              v-if="tabStore.tabGroupMode === 'account'"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="setGroupMode('site')"
          >
            <Globe class="size-4 mr-2" />
            <span class="flex-1">按网站分组</span>
            <Check
              v-if="tabStore.tabGroupMode === 'site'"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger class="cursor-pointer">
          <Palette class="size-4 mr-2" />
          <span class="flex-1">外观</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="min-w-[170px]">
          <DropdownMenuItem
            class="cursor-pointer"
            @click="tabStore.toggleTabIconOnly()"
          >
            <Image class="size-4 mr-2" />
            <span class="flex-1">只显示图标</span>
            <Check
              v-if="tabStore.tabIconOnly"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="tabStore.toggleTabPageLabel()"
          >
            <Tags class="size-4 mr-2" />
            <span class="flex-1">标签页面标识</span>
            <Check
              v-if="tabStore.tabPageLabelVisible"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="tabStore.toggleBookmarkBar()"
          >
            <Bookmark class="size-4 mr-2" />
            <span class="flex-1">快捷网站栏</span>
            <Check
              v-if="tabStore.bookmarkBarVisible"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            class="cursor-pointer"
            @click="toggleImmersiveMode"
          >
            <EyeOff class="size-4 mr-2" />
            <span class="flex-1">沉浸模式</span>
            <Check
              v-if="immersiveMode"
              class="size-4 text-primary"
            />
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
