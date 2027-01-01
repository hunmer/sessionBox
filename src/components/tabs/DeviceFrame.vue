<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import type { DeviceState } from '../../../shared/device-profiles'

const props = defineProps<{
  tabId: string
  bounds: { x: number; y: number; width: number; height: number }
  scale: number
  device: DeviceState
}>()
const edges = ['left', 'right', 'top', 'bottom'] as const
type Edge = typeof edges[number]
const drag = ref<{ edge: Edge; x: number; y: number; scale: number; width: number; height: number } | null>(null)
let pending = 0

function start(event: PointerEvent, edge: Edge) {
  if (event.button !== 0 || !event.isPrimary) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  drag.value = { edge, x: event.clientX, y: event.clientY, scale: props.scale,
    width: props.device.width, height: props.device.height }
}

function move(event: PointerEvent) {
  const initial = drag.value
  if (!initial || !event.isPrimary) return
  const { edge, x, y, scale, width, height } = initial
  // 两侧以中心对称移动，按按下时的缩放比换算为逻辑像素。
  const dx = (event.clientX - x) * 2 / scale
  const dy = (event.clientY - y) * 2 / scale
  cancelAnimationFrame(pending)
  pending = requestAnimationFrame(() => {
    void window.api.tab.resizeDevice(props.tabId, {
      width: width + (edge === 'left' ? -dx : edge === 'right' ? dx : 0),
      height: height + (edge === 'top' ? -dy : edge === 'bottom' ? dy : 0)
    }).catch(() => { drag.value = null })
  })
}
onUnmounted(() => cancelAnimationFrame(pending))
</script>

<template>
  <div class="fixed" :class="device.kind"
    :style="{ left: bounds.x + 'px', top: bounds.y + 'px', width: bounds.width + 'px', height: bounds.height + 'px' }">
    <div class="shell" :style="{ borderRadius: device.kind === 'desktop' ? '7px' : Math.round(18 * scale + 10) + 'px' }" />
    <template v-if="device.resizable">
      <div v-for="edge in edges" :key="edge" class="handle" :class="edge" title="拖动调整屏幕尺寸"
        @pointerdown.prevent="start($event, edge)" @pointermove="move"
        @lostpointercapture="drag = null" @pointercancel="drag = null" />
      <span v-if="drag" class="absolute -top-[22px] left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-primary px-2 text-[11px] leading-5 text-primary-foreground tabular-nums">
        {{ device.width }} × {{ device.height }}
      </span>
    </template>
  </div>
</template>

<style scoped>
.shell {
  position: absolute;
  inset: -10px;
  background: #141519;
  box-shadow: 0 0 0 1px #575960, 0 0 0 3px #292b30, 0 8px 18px #0003;
}
.phone .shell { inset: -19px -9px; }
.phone .shell::before, .phone .shell::after {
  content: '';
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  border-radius: 8px;
  width: 20%;
  height: 4px;
  top: 8px;
  background: #393b40;
}
.phone .shell::after { top: auto; bottom: 8px; height: 3px; width: 28%; background: #e4e4e7; }
.handle {
  position: absolute;
  pointer-events: auto;
  touch-action: none;
  display: grid;
  place-items: center;
}
.left, .right { top: 12%; height: 76%; width: 15px; cursor: ew-resize; }
.top, .bottom { left: 12%; width: 76%; height: 15px; cursor: ns-resize; }
.left { right: 100%; }
.right { left: 100%; }
.top { bottom: 100%; }
.bottom { top: 100%; }
.handle::after { content: ''; background: #93c5fd; border-radius: 4px; width: 4px; height: 32px; }
.top::after, .bottom::after { width: 32px; height: 4px; }
.handle:hover::after, .handle:active::after { background: #3b82f6; }
</style>
