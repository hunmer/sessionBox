<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { Code2, KeyRound, Minus, Plus, Search, Star } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTabStore } from '@/stores/tab'
import { useBookmarkStore } from '@/stores/bookmark'
import AddBookmarkDialog from '@/components/bookmarks/AddBookmarkDialog.vue'
import PasswordPopover from '@/components/toolbar/PasswordPopover.vue'

const emit = defineEmits<{ find: [] }>()
const tabStore = useTabStore()
const bookmarkStore = useBookmarkStore()

// ====== 收藏 ======
const isBookmarked = computed(() => {
  const url = tabStore.activeTab?.url
  if (!url) return false
  return bookmarkStore.isBookmarked(url)
})

const bookmarkDialogOpen = ref(false)

/** 点击收藏项：已收藏则直接取消，否则打开新增对话框 */
function toggleBookmark() {
  const url = tabStore.activeTab?.url
  if (!url) return

  if (isBookmarked.value) {
    const bookmark = bookmarkStore.findBookmarkByUrl(url)
    if (bookmark) {
      bookmarkStore.deleteBookmark(bookmark.id)
    }
  } else {
    bookmarkDialogOpen.value = true
  }
}

onMounted(() => window.addEventListener('shortcut:toggle-favorite', toggleBookmark))
onBeforeUnmount(() => window.removeEventListener('shortcut:toggle-favorite', toggleBookmark))

// ====== 密码/笔记 ======
const passwordPopoverOpen = ref(false)

// ====== 开发者工具 ======
function openDevTools() {
  if (tabStore.activeTabId) tabStore.openDevTools(tabStore.activeTabId)
}

// ====== 缩放控制 ======
const zoomPercentage = computed(() => {
  const level = tabStore.activeZoomLevel
  // Electron zoom level 转百分比：level 0 = 100%，每级约 ±20%
  return Math.round(100 * Math.pow(1.2, level))
})

function handleZoomIn() {
  if (tabStore.activeTabId) tabStore.zoomIn(tabStore.activeTabId)
}

function handleZoomOut() {
  if (tabStore.activeTabId) tabStore.zoomOut(tabStore.activeTabId)
}

function handleZoomReset() {
  if (tabStore.activeTabId) tabStore.zoomReset(tabStore.activeTabId)
}
</script>

<template>
  <Button
    variant="ghost"
    size="icon"
    class="size-5 shrink-0 rounded-sm"
    title="页内搜索"
    aria-label="页内搜索"
    :disabled="!tabStore.activeTabId || tabStore.isInternalPage"
    @click="emit('find')"
  >
    <Search class="size-3" />
  </Button>
  <div
    class="flex shrink-0 items-center"
    role="group"
    aria-label="缩放"
  >
    <Button
      variant="ghost"
      size="icon"
      class="size-5 rounded-sm"
      title="缩小 (Ctrl+-)"
      aria-label="缩小"
      :disabled="!tabStore.activeTabId"
      @click="handleZoomOut"
    >
      <Minus class="size-3" />
    </Button>
    <Button
      variant="ghost"
      class="h-5 min-w-10 rounded-sm px-1 text-[11px] tabular-nums"
      title="重置缩放"
      :aria-label="`当前缩放 ${zoomPercentage}%，点击重置`"
      :disabled="!tabStore.activeTabId"
      @click="handleZoomReset"
    >
      {{ zoomPercentage }}%
    </Button>
    <Button
      variant="ghost"
      size="icon"
      class="size-5 rounded-sm"
      title="放大 (Ctrl++)"
      aria-label="放大"
      :disabled="!tabStore.activeTabId"
      @click="handleZoomIn"
    >
      <Plus class="size-3" />
    </Button>
  </div>
  <Button
    variant="ghost"
    size="icon"
    class="h-5 w-5 shrink-0 rounded-sm"
    :title="isBookmarked ? '取消收藏' : '收藏此页'"
    :aria-label="isBookmarked ? '取消收藏' : '收藏此页'"
    :disabled="!tabStore.activeTabId"
    @click="toggleBookmark"
  >
    <Star
      class="size-3"
      :class="isBookmarked && 'text-yellow-500 fill-yellow-500'"
    />
  </Button>
  <Popover v-model:open="passwordPopoverOpen">
    <PopoverTrigger as-child>
      <Button
        variant="ghost"
        size="icon"
        class="h-5 w-5 shrink-0 rounded-sm"
        title="密码/笔记"
        aria-label="密码/笔记"
        :disabled="!tabStore.activeTabId"
      >
        <KeyRound class="size-3" />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      side="top"
      align="end"
      :side-offset="4"
      class="w-80 p-0"
      aria-label="密码/笔记"
    >
      <PasswordPopover @open-full="passwordPopoverOpen = false" />
    </PopoverContent>
  </Popover>
  <Button
    variant="ghost"
    size="icon"
    class="h-5 w-5 shrink-0 rounded-sm"
    title="开发者工具"
    aria-label="开发者工具"
    :disabled="!tabStore.activeTabId"
    @click="openDevTools"
  >
    <Code2 class="size-3" />
  </Button>

  <!-- 收藏对话框 -->
  <AddBookmarkDialog
    v-model:open="bookmarkDialogOpen"
    :edit-site="null"
    :default-page-id="tabStore.activeTab?.pageId"
    :default-url="tabStore.activeTab?.url"
    :default-title="tabStore.activeTab?.title"
  />
</template>
