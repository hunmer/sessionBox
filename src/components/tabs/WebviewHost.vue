<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import DeviceFrame from './DeviceFrame.vue'
import type { DeviceState } from '../../../shared/device-profiles'
import WebviewSkeleton from './WebviewSkeleton.vue'
import { useTabStore } from '@/stores/tab'

interface WebviewSpec {
  tabId: string
  partition: string
  userAgent: string
  visible: boolean
  preview?: boolean
  bounds: { x: number; y: number; width: number; height: number }
}

type WebviewElement = HTMLElement & { getWebContentsId: () => number }

const views = ref<Record<string, WebviewSpec>>({})
const tabStore = useTabStore()
interface Frame {
  tabId: string
  bounds: WebviewSpec['bounds']
  device: DeviceState
  scale: number
}
const frames = ref<Record<string, Frame>>({})

// 占位仅覆盖 attach/扩展初始化期间的白屏；主进程上报首个 nav-state
// （did-start-loading，页面开始加载）即移除，后续导航由 webview 自行渐进渲染
const shouldShowPlaceholder = (tabId: string) => !tabStore.navStates.has(tabId)

const boundsStyle = (view: WebviewSpec) => ({
  left: `${view.bounds.x}px`,
  top: `${view.bounds.y}px`,
  width: `${view.bounds.width}px`,
  height: `${view.bounds.height}px`
})
const elements = new Map<string, WebviewElement>()
const attachedTabIds = new Set<string>()
const attachingTabIds = new Set<string>()
const attachRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const cleanups: Array<() => void> = []

function dismissHostOverlays(webview: WebviewElement) {
  // Guest 页面内的点击不会冒泡到宿主文档，补发事件触发弹层的 outside-click。
  webview.dispatchEvent(new window.PointerEvent('pointerdown', {
    bubbles: true,
    composed: true,
    pointerType: 'mouse'
  }))
}

function addView(request: { tabId: string; partition: string; userAgent: string }) {
  if (views.value[request.tabId]) return
  views.value[request.tabId] = {
    ...request,
    visible: false,
    bounds: { x: 0, y: 0, width: 0, height: 0 }
  }
}

function bindElement(tabId: string, element: unknown) {
  const webview = element as WebviewElement | null
  if (!webview || elements.get(tabId) === webview) return
  elements.set(tabId, webview)

  const attach = (attempt = 0) => {
    if (attachedTabIds.has(tabId) || attachingTabIds.has(tabId) || elements.get(tabId) !== webview) return

    try {
      const webContentsId = webview.getWebContentsId()
      if (webContentsId > 0) {
        attachingTabIds.add(tabId)
        console.log('[WebviewHost] attaching guest', { tabId, webContentsId, attempt })
        void window.api.tab.attachWebview(tabId, webContentsId).then((attached) => {
          if (elements.get(tabId) !== webview) return
          attachingTabIds.delete(tabId)
          if (attached) {
            attachedTabIds.add(tabId)
            const timer = attachRetryTimers.get(tabId)
            if (timer) clearTimeout(timer)
            attachRetryTimers.delete(tabId)
            console.log('[WebviewHost] guest attached', { tabId, webContentsId })
            return
          }
          scheduleRetry(attempt + 1)
        }).catch((error) => {
          if (elements.get(tabId) !== webview) return
          attachingTabIds.delete(tabId)
          console.error('[WebviewHost] attach guest failed', { tabId, webContentsId, error })
          scheduleRetry(attempt + 1)
        })
        return
      }
    } catch {
      // webview 尚未完成 attach，继续短时重试。
    }

    scheduleRetry(attempt + 1)
  }

  const scheduleRetry = (attempt: number) => {
    if (attempt > 100 || attachedTabIds.has(tabId) || attachRetryTimers.has(tabId)) return
    const timer = setTimeout(() => {
      attachRetryTimers.delete(tabId)
      attach(attempt)
    }, 50)
    attachRetryTimers.set(tabId, timer)
  }

  // The guest always starts at about:blank. Wait for that initial navigation
  // to finish before handing it to the main process, otherwise it can abort
  // a deferred extension-aware navigation and leave the tab blank.
  webview.addEventListener('dom-ready', () => attach())
}

onMounted(async () => {
  cleanups.push(
    window.api.on('tab:phone-frame', payload => {
      const frame = payload as Frame
      if (frame.bounds) frames.value[frame.tabId] = frame
      else delete frames.value[frame.tabId]
    }),
    window.api.on('tab-webview:create', (payload) => addView(payload as WebviewSpec)),
    window.api.on('tab-webview:set-visible', (payload) => {
      const { tabId, visible, preview = false } = payload as Pick<WebviewSpec, 'tabId' | 'visible' | 'preview'>
      if (views.value[tabId]) Object.assign(views.value[tabId], { visible, preview })
    }),
    window.api.on('tab-webview:set-bounds', (payload) => {
      const { tabId, bounds } = payload as Pick<WebviewSpec, 'tabId' | 'bounds'>
      if (views.value[tabId]) views.value[tabId].bounds = bounds
    }),
    window.api.on('tab:focused', (payload) => {
      const webview = elements.get(payload as string)
      if (webview) dismissHostOverlays(webview)
    }),
    window.api.on('tab-webview:destroy', (payload) => {
      const { tabId } = payload as { tabId: string }
      delete views.value[tabId]
      elements.delete(tabId)
      attachedTabIds.delete(tabId)
      attachingTabIds.delete(tabId)
      const timer = attachRetryTimers.get(tabId)
      if (timer) clearTimeout(timer)
      attachRetryTimers.delete(tabId)
    })
  )

  const pending = await window.api.tab.listRequestedWebviews()
  for (const request of pending) addView(request)
  await nextTick()
})

onUnmounted(() => {
  for (const cleanup of cleanups) cleanup()
  for (const timer of attachRetryTimers.values()) clearTimeout(timer)
  attachRetryTimers.clear()
  elements.clear()
})
</script>

<template>
  <div class="pointer-events-none fixed inset-0 z-[5]">
    <DeviceFrame v-for="frame in frames" :key="'device-' + frame.tabId" v-bind="frame" />
    <template v-for="view in views" :key="view.tabId">
      <webview
        :ref="(element: unknown) => bindElement(view.tabId, element)"
        src="about:blank"
        allowpopups
        disableblinkfeatures="DocumentPictureInPictureAPI"
        :partition="view.partition || undefined"
        :useragent="view.userAgent"
        class="fixed bg-background"
        :style="{
          display: view.visible || view.preview || (view.bounds.width > 0 && view.bounds.height > 0) ? 'flex' : 'none',
          visibility: view.visible || view.preview ? 'visible' : 'hidden',
          opacity: view.preview && !view.visible ? 0 : 1,
          transform: view.preview && !view.visible ? 'scale(.4)' : undefined,
          transformOrigin: 'top left',
          ...boundsStyle(view),
          borderRadius: frames[view.tabId] && frames[view.tabId].device.kind !== 'desktop'
            ? Math.round(frames[view.tabId].scale * 18) + 'px' : undefined,
          pointerEvents: view.visible ? 'auto' : 'none'
        }"
      />
      <!-- webview 原生绘制在其加载完成前是空白，占位层需叠在其上（同容器 DOM 顺序后者居上）。
           bg-popover 是壁纸透明化机制中保持不透明的表面（见 wallpaper.ts OPAQUE_SURFACES），
           避免半透明的 bg-background 透出主题壁纸 -->
      <div
        v-if="view.visible && shouldShowPlaceholder(view.tabId)"
        class="fixed overflow-hidden bg-popover"
        :style="boundsStyle(view)"
      >
        <WebviewSkeleton />
      </div>
    </template>
  </div>
</template>
