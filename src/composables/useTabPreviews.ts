import { ref, watch, onUnmounted, type ObjectDirective } from 'vue'
import { useTabStore } from '@/stores/tab'

/** 仅为视口内的预览卡取图，标签和工作区概览共用。 */
export function useTabPreviews(isOpen: () => boolean, mode: 'tabs' | 'workspaces' = 'tabs') {
  const tabStore = useTabStore()
  const screenshots = ref(new Map<string, string | null>())

  const visible = new Set<string>()
  const pending = new Set<string>()
  let refreshTimer: ReturnType<typeof setInterval> | null = null
  let capturing = false
  let generation = 0

  function forgetPreview(id: string) {
    visible.delete(id)
    pending.delete(id)
    screenshots.value.delete(id)
  }

  // 主进程每批并发 4 个。每批之间重新检查，滚出视口或关闭时不再提交后续任务。
  async function captureVisible() {
    if (capturing || !refreshTimer) return
    capturing = true
    try {
      while (pending.size && refreshTimer) {
        const ids = Array.from(pending).slice(0, 4)
        for (const id of ids) pending.delete(id)
        const current = generation
        const results = await window.api.tab.capture(ids, mode === 'workspaces')
        if (current !== generation) continue
        for (const id of ids) {
          if (visible.has(id) && (results[id] || !screenshots.value.has(id))) {
            screenshots.value.set(id, results[id] ?? null)
          }
        }
      }
    } finally {
      capturing = false
    }
  }

  function refreshVisible() {
    if (capturing) return
    for (const id of visible) {
      if (!tabStore.frozenTabIds.has(id)) pending.add(id)
    }
    void captureVisible()
  }

  const observer = new window.IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const id = (target as HTMLElement).dataset.previewId
      if (!id) continue
      if (!isIntersecting || tabStore.frozenTabIds.has(id)) {
        forgetPreview(id)
      } else {
        visible.add(id)
        if (refreshTimer) pending.add(id)
      }
    }
    void captureVisible()
  })

  function observeCard(el: HTMLElement, id: string) {
    observer.unobserve(el)
    if (el.dataset.previewId) forgetPreview(el.dataset.previewId)
    el.dataset.previewId = id
    if (id) observer.observe(el)
  }

  const vPreview: ObjectDirective<HTMLElement, string> = {
    mounted: (el, { value }) => observeCard(el, value),
    updated(el, { value, oldValue }) {
      if (value !== oldValue) observeCard(el, value)
    },
    beforeUnmount: el => observeCard(el, '')
  }

  function stopAutoRefresh() {
    generation++
    if (refreshTimer) clearInterval(refreshTimer)
    refreshTimer = null
    pending.clear()
    screenshots.value.clear()
  }

  function syncVisibility() {
    stopAutoRefresh()
    if (!isOpen() || document.hidden) return
    refreshTimer = setInterval(refreshVisible, mode === 'workspaces' ? 1_000 : 5_000)
    refreshVisible()
  }

  watch(isOpen, open => {
    if (open) {
      document.addEventListener('visibilitychange', syncVisibility)
    } else {
      document.removeEventListener('visibilitychange', syncVisibility)
    }
    syncVisibility()
  }, { immediate: true })

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', syncVisibility)
    observer.disconnect()
    stopAutoRefresh()
  })

  return { screenshots, vPreview }
}
