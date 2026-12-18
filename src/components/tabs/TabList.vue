<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/vue-virtual'
import draggable from 'vuedraggable'
import { useTabStore } from '@/stores/tab'
import { useSplitStore } from '@/stores/split'
import { moveTab, type TabRow } from './tab-list'

const props = defineProps<{ vertical?: boolean }>()
defineSlots<{
  default(props: { tab: TabRow; collapsed: boolean; toggle: () => void; count: number }): unknown
}>()

const tabStore = useTabStore()
const splitStore = useSplitStore()
const viewport = ref<HTMLElement | null>(null)
const all = computed<TabRow[]>(() => tabStore.groupedWorkspaceTabs)
const collapsedGroups = ref(new Set<string>())
const groupKey = (tab: TabRow) => `${tab.groupName}::${tab.groupColor ?? ''}`
const collapsed = (tab: TabRow) => !!tab.groupName && collapsedGroups.value.has(groupKey(tab))
const rows = computed(() => collapsedGroups.value.size
  ? all.value.filter(tab => tab.isGroupStart || !collapsed(tab))
  : all.value)
const counts = computed(() => {
  const result = new Map<string, number>()
  for (const tab of all.value) {
    const key = groupKey(tab)
    result.set(key, (result.get(key) ?? 0) + 1)
  }
  return result
})

function slotProps(tab: TabRow) {
  return {
    tab,
    collapsed: collapsed(tab),
    count: tab.isGroupStart && collapsed(tab) ? counts.value.get(groupKey(tab)) ?? 0 : 0,
    toggle: () => {
      const key = groupKey(tab)
      if (!collapsedGroups.value.delete(key)) collapsedGroups.value.add(key)
    }
  }
}

const virtual = computed(() => rows.value.length > 40)
const dragId = ref<string | null>(null)
const dropTarget = ref<{ id: string; after: boolean } | null>(null)
const activeId = computed(() => splitStore.isSplitActive
  ? splitStore.focusedPane?.activeTabId : tabStore.activeTabId)
const indices = computed(() => new Map(rows.value.map((tab, i) => [tab.id, i])))
const activeIndex = computed(() => indices.value.get(activeId.value ?? '') ?? -1)
const listClass = computed(() => props.vertical
  ? 'flex-1 min-h-0 overflow-y-auto p-1'
  : 'flex-1 min-w-0 h-full overflow-x-auto overflow-y-hidden')

function itemClass(tab: TabRow) {
  return [props.vertical ? 'w-full tab-item-wrapper--vertical' : 'flex items-center gap-0.5 flex-shrink-0', {
    'tab-pinned': tab.pinned,
    'tab-item-wrapper--closing': tabStore.closingTabIds.has(tab.id)
  }]
}

// 使用位置作为尺寸缓存键，反复开关标签不会积累历史 ID。实际宽高由 ResizeObserver 校正。
const list = useVirtualizer<HTMLElement, HTMLElement>(computed(() => {
  const items = rows.value
  const source = dragId.value ? indices.value.get(dragId.value) ?? -1 : -1
  const iconOnly = tabStore.tabIconOnly
  return {
    enabled: virtual.value,
    horizontal: !props.vertical,
    count: items.length,
    getScrollElement: () => viewport.value,
    gap: props.vertical ? 2 : 4,
    overscan: 4,
    estimateSize: (index: number) => props.vertical
      ? (items[index].isGroupStart ? 59 : 30) : (iconOnly ? 32 : 160),
    rangeExtractor: (range: Range) => {
      const indices = defaultRangeExtractor(range)
      // 滚出视口时仍保留原生拖拽源，保证 dragend 能正常清理。
      if (source >= 0 && !indices.includes(source)) indices.push(source)
      return indices
    }
  }
}))

function revealActive() {
  const index = activeIndex.value
  if (index < 0) return
  if (virtual.value) {
    list.value.scrollToIndex(index, { align: 'auto' })
  } else {
    viewport.value?.querySelectorAll<HTMLElement>('.tab-item-wrapper')[index]
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }
}

// 普通列表进入动画从零宽/高展开，首次定位时目标可能还没有实际尺寸。
function onItemExpanded(event: globalThis.TransitionEvent, tab: TabRow) {
  if (tab.id !== activeId.value || tabStore.closingTabIds.has(tab.id)) return
  if (event.propertyName !== (props.vertical ? 'height' : 'width')) return
  const el = event.currentTarget as HTMLElement
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

watch(activeId, id => {
  if (!id || !collapsedGroups.value.size) return
  const tab = all.value.find(tab => tab.id === id)
  if (tab) collapsedGroups.value.delete(groupKey(tab))
})
watch([activeIndex, virtual], () => nextTick(revealActive))
watch(() => [tabStore.tabIconOnly, tabStore.tabGroupMode], () => {
  list.value.measure()
  nextTick(revealActive)
})
onMounted(() => nextTick(revealActive))

function onWheel(event: globalThis.WheelEvent) {
  if (props.vertical || event.deltaX || event.shiftKey || event.ctrlKey || event.metaKey) return
  const el = event.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth) return
  event.preventDefault()
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
  el.scrollLeft += event.deltaY * unit
}

function reorder(source: string, target: string, after: boolean) {
  const ids = moveTab(all.value, source, target, after)
  if (ids) void tabStore.reorderTabs(ids)
}

function onChange({ moved }: { moved?: { element: TabRow; oldIndex: number; newIndex: number } }) {
  if (!moved) return
  const target = rows.value[moved.newIndex]
  if (target) reorder(moved.element.id, target.id, moved.oldIndex < moved.newIndex)
}

function startDrag(event: DragEvent, tab: TabRow) {
  if (!event.dataTransfer || tab.pinned) return
  dragId.value = tab.id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-sessionbox-tab', tab.id)
}

function endDrag() {
  dragId.value = null
  dropTarget.value = null
}

function dragOver(event: DragEvent, tab: TabRow) {
  if (!dragId.value) return
  event.preventDefault()
  event.stopPropagation()
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const after = props.vertical ? event.clientY > box.top + box.height / 2 : event.clientX > box.left + box.width / 2
  if (event.type === 'drop') {
    reorder(dragId.value, tab.id, after)
    endDrag()
  } else if (dropTarget.value?.id !== tab.id || dropTarget.value.after !== after) {
    dropTarget.value = { id: tab.id, after }
  }
}
</script>

<template>
  <div
    ref="viewport"
    :class="listClass"
    @wheel="onWheel"
  >
    <draggable
      v-if="!virtual"
      :model-value="rows"
      :animation="150"
      item-key="id"
      filter=".tab-pinned"
      :class="vertical ? 'flex flex-col gap-0.5' : 'flex h-full items-center gap-1'"
      @change="onChange"
    >
      <template #item="{ element: tab }">
        <div
          class="tab-item-wrapper"
          :class="itemClass(tab)"
          :data-tab-id="tab.id"
          @transitionend.self="onItemExpanded($event, tab)"
        >
          <slot v-bind="slotProps(tab)" />
        </div>
      </template>
    </draggable>
    <div
      v-else
      class="relative"
      :style="vertical ? { height: list.getTotalSize() + 'px' } : { width: list.getTotalSize() + 'px', height: '100%' }"
    >
      <div
        v-for="item in list.getVirtualItems()"
        :key="rows[item.index].id"
        :ref="el => list.measureElement(el as HTMLElement | null)"
        class="absolute left-0 tab-item-wrapper"
        :class="itemClass(rows[item.index])"
        :data-index="item.index"
        :data-tab-id="rows[item.index].id"
        :style="vertical
          ? { top: item.start + 'px' }
          : { top: '50%', transform: `translate3d(${item.start}px, -50%, 0)` }"
        :draggable="!rows[item.index].pinned"
        @dragstart="startDrag($event, rows[item.index])"
        @dragover.capture="dragOver($event, rows[item.index])"
        @drop.capture="dragOver($event, rows[item.index])"
        @dragend="endDrag"
      >
        <slot v-bind="slotProps(rows[item.index])" />
        <span
          v-if="dropTarget?.id === rows[item.index].id"
          class="absolute bg-primary pointer-events-none"
          :class="vertical
            ? ['inset-x-0 h-0.5', dropTarget.after ? 'bottom-0' : 'top-0']
            : ['inset-y-0 w-0.5', dropTarget.after ? 'right-0' : 'left-0']"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.tab-item-wrapper[data-index]:not(.tab-item-wrapper--vertical, .tab-item-wrapper--closing) {
  width: max-content;
}
.tab-item-wrapper[draggable="true"] {
  -webkit-user-drag: element;
}
</style>
