<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { X, Globe, ExternalLink, Loader2, Snowflake, Volume2, VolumeX, Pin, PinOff } from 'lucide-vue-next'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type { Tab } from '@/types'
import { useTabStore } from '@/stores/tab'
import { useSplitStore } from '@/stores/split'
import { usePageStore } from '@/stores/page'
import { getDomain, getFaviconUrl } from '@/lib/utils'
import { extractNavigableDropUrl, hasSupportedExternalDrop } from '@/lib/external-drop'

const props = defineProps<{
  tab: Tab
  vertical?: boolean
  groupColor?: string
}>()

const tabStore = useTabStore()
const splitStore = useSplitStore()
const pageStore = usePageStore()

// 内部页面名称映射
const internalPageNames: Record<string, string> = {
  bookmarks: '书签管理',
  history: '历史记录',
  downloads: '下载管理',
  recordings: '录制管理中心',
}

// 判断是否为内部页面
const isInternalPage = computed(() => props.tab.url?.startsWith('sessionbox://'))

// 网页标题
const pageTitle = computed(() => {
  // 内部页面：返回映射的中文名称
  if (isInternalPage.value) {
    const path = props.tab.url!.replace('sessionbox://', '')
    return internalPageNames[path] || path
  }
  if (!props.tab.url?.startsWith('http')) return props.tab.title || '新标签页'
  const title = props.tab.title
  if (props.tab.opensInChrome && (!title || title === '新标签页')) return getDomain(props.tab.url)
  // 排除初始占位标题（页面名或"新标签页"），视为尚未加载
  if (!title || title === '新标签页') return ''
  const page = pageStore.getPage(props.tab.pageId)
  if (title === page?.name) return ''
  return title
})
// 页面标识：页面名
const pageLabel = computed(() => {
  // 内部页面不显示页面名
  if (isInternalPage.value) return ''
  return pageStore.getPage(props.tab.pageId)?.name ?? ''
})
const isActive = computed(() => {
  if (splitStore.isSplitActive) {
    return splitStore.focusedPane?.activeTabId === props.tab.id
  }

  return tabStore.activeTabId === props.tab.id
})
// 仅图标模式：开启后未激活标签只显示网站图标
const iconOnly = computed(() => tabStore.tabIconOnly && !isActive.value)
const isLoading = computed(() => tabStore.navStates.get(props.tab.id)?.isLoading ?? false)
const faviconUrl = computed(() => {
  // 已加载的标签使用页面报告的图标
  const loaded = tabStore.favicons.get(props.tab.id)
  if (loaded) return loaded
  // 未加载的标签也按 URL 推导图标（本地缓存，未命中由主进程自动下载）
  if (!props.tab.url?.startsWith('http')) return ''
  return getFaviconUrl(props.tab.url, tabStore.faviconVersions.get(getDomain(props.tab.url)))
})
// 网站图标加载状态：加载中显示脉动占位，失败回退 Globe
const faviconState = ref<'loading' | 'loaded' | 'error'>('loading')
watch(faviconUrl, () => { faviconState.value = 'loading' })
const showFaviconImg = computed(() => !!faviconUrl.value && faviconState.value !== 'error')
const isFrozen = computed(() => tabStore.frozenTabIds.has(props.tab.id))
const isPinned = computed(() => !!props.tab.pinned)
const isMuted = computed(() => !!props.tab.muted)

// 激活态样式：分组模式下使用分组颜色，否则使用默认主题色
const activeStyle = computed(() => {
  if (!isActive.value || !props.groupColor) return {}
  const c = props.groupColor
  return {
    backgroundColor: c + '22',
    color: c,
    borderColor: c + '55'
  }
})

function handleClose(e: MouseEvent) {
  e.stopPropagation()
  tabStore.closeTab(props.tab.id)
}

// 关闭其他标签页（保留当前，跳过固定的）
function handleCloseOther() {
  tabStore.closeOtherTabs(props.tab.id)
}
// 关闭左侧标签页（跳过固定的）
function handleCloseLeft() {
  tabStore.closeLeftTabs(props.tab.id)
}
// 关闭右侧标签页（跳过固定的）
function handleCloseRight() {
  tabStore.closeRightTabs(props.tab.id)
}

// 获取当前标签页的域名
function getTabHostname(): string {
  try {
    return new URL(props.tab.url).hostname
  } catch {
    return ''
  }
}

// 当前网站是否在静音列表中
const isSiteMuted = computed(() => {
  const hostname = getTabHostname()
  return hostname ? tabStore.isSiteMuted(hostname) : false
})

// 切换当前网站的静音状态
async function handleToggleSiteMute() {
  const hostname = getTabHostname()
  if (!hostname) return
  if (isSiteMuted.value) {
    await tabStore.unmuteSite(hostname)
    // 同时解除当前标签页的静音
    if (props.tab.muted) {
      tabStore.toggleMute(props.tab.id)
    }
  } else {
    await tabStore.muteSite(hostname)
    // 同时静音当前标签页
    if (!props.tab.muted) {
      tabStore.toggleMute(props.tab.id)
    }
  }
}

// 当前标签页的域名是否在静音列表中（仅用于菜单显示判断）
const isWebPage = computed(() => props.tab.url?.startsWith('http'))

// ====== 悬浮预览 ======
const api = window.api
// 首次使用才挂载浮层，之后由组件自己管理关闭动画。
const menuMounted = ref(false)
const previewMounted = ref(false)
const previewOpen = ref(false)
const screenshotUrl = ref<string | null>(null)
const screenshotLoading = ref(false)
let hoverTimer: ReturnType<typeof setTimeout> | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null
let dropActivateTimer: ReturnType<typeof setTimeout> | null = null

let expiryTimer: ReturnType<typeof setTimeout> | null = null
let previewRequest = 0
const CACHE_TTL = 30_000 // 30 秒

const canPreview = computed(
  () => !props.tab.opensInChrome && !isFrozen.value && !isInternalPage.value && isWebPage.value
)

function clearTimers() {
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null }
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
  if (dropActivateTimer) { clearTimeout(dropActivateTimer); dropActivateTimer = null }
}

function handleTriggerEnter() {
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
  if (!canPreview.value) return
  hoverTimer = setTimeout(() => {
    if (!canPreview.value || document.hidden) return
    previewMounted.value = true
    previewOpen.value = true
    capturePreview()
  }, 1500)
}

function handleTriggerLeave() {
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null }
  closeTimer = setTimeout(() => { previewOpen.value = false }, 150)
}

function handleContentEnter() {
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
}

function handleContentLeave() {
  closeTimer = setTimeout(() => { previewOpen.value = false }, 150)
}

function releasePreview() {
  previewRequest++
  if (expiryTimer) clearTimeout(expiryTimer)
  expiryTimer = null
  screenshotUrl.value = null
  screenshotLoading.value = false
}

async function capturePreview() {
  if (expiryTimer || screenshotLoading.value) return
  const request = ++previewRequest
  screenshotLoading.value = true
  try {
    const results = await api.tab.capture([props.tab.id])
    if (request !== previewRequest) return
    screenshotUrl.value = results[props.tab.id] ?? null
    expiryTimer = setTimeout(() => {
      if (!previewOpen.value) releasePreview()
      else expiryTimer = null
    }, CACHE_TTL)
  } finally {
    if (request === previewRequest) screenshotLoading.value = false
  }
}

watch(previewOpen, open => {
  if (!open && !expiryTimer) releasePreview()
})
watch([() => props.tab.url, isFrozen], () => {
  previewOpen.value = false
  releasePreview()
})

const isDropTarget = ref(false)

function handleDropDragOver(event: DragEvent) {
  if (!hasSupportedExternalDrop(event)) return

  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }

  isDropTarget.value = true
  if (dropActivateTimer || isActive.value || props.tab.opensInChrome) return

  dropActivateTimer = setTimeout(() => {
    dropActivateTimer = null
    void tabStore.switchTab(props.tab.id)
  }, 200)
}

function handleDropDragLeave(event: DragEvent) {
  const currentTarget = event.currentTarget as HTMLElement | null
  const relatedTarget = event.relatedTarget as Node | null
  if (currentTarget?.contains(relatedTarget)) return

  isDropTarget.value = false
  if (dropActivateTimer) {
    clearTimeout(dropActivateTimer)
    dropActivateTimer = null
  }
}

async function handleExternalDrop(event: DragEvent) {
  const url = extractNavigableDropUrl(event)
  isDropTarget.value = false
  if (dropActivateTimer) {
    clearTimeout(dropActivateTimer)
    dropActivateTimer = null
  }
  if (!url) return

  event.preventDefault()
  if (!props.tab.opensInChrome) await tabStore.switchTab(props.tab.id)
  await tabStore.navigate(props.tab.id, url)
}

onBeforeUnmount(() => {
  clearTimers()
  releasePreview()
})
</script>

<template>
  <Popover :open="previewOpen">
    <PopoverAnchor>
      <ContextMenu @update:open="menuMounted = true">
        <ContextMenuTrigger as-child>
          <div
            class="group flex items-center gap-2 h-[30px] cursor-pointer transition-[color,background-color,border-color,box-shadow,opacity,padding] select-none border rounded-xl"
            :class="[
              iconOnly ? 'px-2' : 'px-3',
              vertical ? 'w-full' : '',
              isDropTarget
                ? 'bg-accent/60 text-accent-foreground border-accent'
                : '',
              isActive && groupColor
                ? 'shadow-sm font-medium'
                : isActive
                  ? 'bg-primary/15 text-primary border-primary/30 shadow-sm font-medium'
                  : 'border-border/60 text-muted-foreground hover:bg-muted/60 hover:text-foreground'
            ]"
            :style="activeStyle"
            :title="tab.opensInChrome ? '在独立 Chrome 容器中打开' : undefined"
            @click="tabStore.switchTab(tab.id)"
            @mouseenter="handleTriggerEnter"
            @mouseleave="handleTriggerLeave"
            @dragover.stop="handleDropDragOver"
            @dragleave.stop="handleDropDragLeave"
            @drop.stop="handleExternalDrop"
          >
            <ExternalLink v-if="tab.opensInChrome" class="size-3.5 shrink-0 text-primary" />
            <Loader2
              v-else-if="isLoading"
              class="w-3.5 h-3.5 flex-shrink-0 animate-spin"
              :class="isActive && groupColor ? '' : 'text-primary/50'"
              :style="isActive && groupColor ? { color: groupColor + '80' } : {}"
            />
            <Snowflake
              v-else-if="isFrozen"
              class="w-3.5 h-3.5 flex-shrink-0 text-blue-400"
            />
            <img
              v-else-if="showFaviconImg"
              :src="faviconUrl"
              class="w-3.5 h-3.5 flex-shrink-0 rounded-sm"
              :class="faviconState === 'loading' ? 'animate-pulse bg-primary/10' : ''"
              @load="faviconState = 'loaded'"
              @error="faviconState = 'error'"
            >
            <Globe
              v-else
              class="w-3.5 h-3.5 flex-shrink-0 opacity-50"
            />
            <Transition name="tab-label">
              <span
                v-if="!iconOnly"
                class="truncate text-xs transition-[max-width] duration-200 ease-out"
                :class="vertical ? 'flex-1 min-w-0' : isPinned ? 'max-w-[100px]' : 'max-w-[120px]'"
              >{{ pageTitle || pageLabel || '新标签页' }}</span>
            </Transition>
            <Transition name="tab-label">
              <span
                v-if="!iconOnly && pageTitle && pageLabel && tabStore.tabPageLabelVisible"
                class="truncate text-[10px] text-muted-foreground/60 max-w-[60px] flex-shrink-0"
              >{{ pageLabel }}</span>
            </Transition>
            <Transition name="tab-icon">
              <VolumeX
                v-if="!iconOnly && isMuted"
                class="w-3 h-3 flex-shrink-0 text-muted-foreground"
              />
            </Transition>
            <Transition name="tab-icon">
              <Pin
                v-if="!iconOnly && isPinned"
                class="w-3 h-3 flex-shrink-0 text-muted-foreground"
              />
            </Transition>
            <Transition name="tab-icon">
              <button
                v-if="!isPinned"
                class="flex-shrink-0 p-0.5 rounded-full transition-opacity"
                :class="[
                  vertical ? 'ml-auto' : '',
                  iconOnly
                    ? 'hidden group-hover:inline-flex'
                    : 'opacity-0 group-hover:opacity-100'
                ]"
                @click="handleClose"
              >
                <X class="w-3 h-3" />
              </button>
            </Transition>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          v-if="menuMounted"
          class="w-48"
        >
          <ContextMenuSub v-if="!tab.opensInChrome">
            <ContextMenuSubTrigger>
              <VolumeX
                v-if="isMuted"
                class="w-3.5 h-3.5 mr-2"
              />
              <Volume2
                v-else
                class="w-3.5 h-3.5 mr-2"
              />
              静音
            </ContextMenuSubTrigger>
            <ContextMenuSubContent class="w-40">
              <ContextMenuItem @click="tabStore.toggleMute(tab.id)">
                {{ isMuted ? '取消静音标签' : '静音标签' }}
              </ContextMenuItem>
              <ContextMenuItem
                v-if="isWebPage"
                @click="handleToggleSiteMute"
              >
                {{ isSiteMuted ? '取消静音此网站' : '静音此网站' }}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem @click="tabStore.togglePin(tab.id)">
            <PinOff
              v-if="isPinned"
              class="w-3.5 h-3.5 mr-2"
            />
            <Pin
              v-else
              class="w-3.5 h-3.5 mr-2"
            />
            {{ isPinned ? '取消固定' : '固定标签' }}
          </ContextMenuItem>
          <ContextMenuItem v-if="tab.opensInChrome" @click="tabStore.switchTab(tab.id)">
            <ExternalLink class="mr-2 size-3.5" />
            在 Chrome 中打开
          </ContextMenuItem>
          <ContextMenuSub v-else>
            <ContextMenuSubTrigger>
              打开到
            </ContextMenuSubTrigger>
            <ContextMenuSubContent class="w-40">
              <ContextMenuItem @click="tabStore.openInNewWindow(tab.id)">
                新窗口打开
              </ContextMenuItem>
              <ContextMenuItem @click="tabStore.openAtTaskbar(tab.id)">
                任务栏打开
              </ContextMenuItem>
                <ContextMenuItem @click="tabStore.openInBrowser(tab.id)">
                系统浏览器打开
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextMenuItem @click="handleCloseOther">
            关闭其他标签页
          </ContextMenuItem>
          <ContextMenuItem @click="handleCloseLeft">
            关闭左边
          </ContextMenuItem>
          <ContextMenuItem @click="handleCloseRight">
            关闭右边
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </PopoverAnchor>
    <PopoverContent
      v-if="previewMounted"
      :side="vertical ? 'right' : 'bottom'"
      :side-offset="4"
      class="w-[280px] p-0 overflow-hidden pointer-events-auto"
    >
      <div
        @mouseenter="handleContentEnter"
        @mouseleave="handleContentLeave"
      >
        <!-- 截图区域 -->
        <div class="aspect-video bg-muted relative overflow-hidden">
          <img
            v-if="screenshotUrl"
            :src="screenshotUrl"
            alt=""
            class="w-full h-full object-cover object-top"
          >
          <div
            v-else-if="screenshotLoading"
            class="w-full h-full flex items-center justify-center"
          >
            <div class="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
          <div
            v-else
            class="w-full h-full flex items-center justify-center"
          >
            <Globe class="w-5 h-5 text-muted-foreground/30" />
          </div>
        </div>
        <!-- 标签信息 -->
        <div class="px-2.5 py-1.5 bg-background">
          <div class="flex items-center gap-1.5">
            <img
              v-if="faviconUrl"
              :src="faviconUrl"
              alt=""
              class="w-3.5 h-3.5 rounded-sm flex-shrink-0"
            >
            <Globe
              v-else
              class="w-3.5 h-3.5 flex-shrink-0 opacity-50"
            />
            <p class="text-[11px] font-medium truncate">
              {{ pageTitle || '新标签页' }}
            </p>
          </div>
          <p class="text-[10px] text-muted-foreground truncate mt-0.5">
            {{ getDomain(tab.url || '') }}
          </p>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>
