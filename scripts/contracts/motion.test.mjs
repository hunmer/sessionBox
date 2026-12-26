import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import tailwind from '@tailwindcss/vite'
import { cva } from 'class-variance-authority'
import * as pinia from 'pinia'
import { build } from 'vite'
import * as vue from 'vue'
import { load } from './load.mjs'

// 仅编译 src 的样式，禁止测试文件中的类名影响 Tailwind 的候选集。
const src = name => fileURLToPath(new URL('../../src/' + name, import.meta.url))
const normal = new Map()
const reduced = new Map()
const keyframes = new Map()
await build({
  root: src(''), configFile: false, logLevel: 'error', plugins: [tailwind()],
  build: { write: false, cssMinify: false, rollupOptions: { input: src('styles/globals.css') } },
  css: { postcss: { plugins: [{
    postcssPlugin: 'inspect-motion',
    Once(root) {
      root.walkAtRules('keyframes', rule => keyframes.set(rule.params, rule))
      root.walkRules(rule => {
        const target = rule.parent.params === '(prefers-reduced-motion: reduce)' ? reduced : normal
        const props = Object.fromEntries(rule.nodes.map(d => [d.prop, d.value]))
        for (const selector of rule.selectors) target.set(selector.replaceAll('\\', ''), props)
      })
    },
  }] } },
})

for (const [state, utility, name] of [
  ['open', 'animate-in', 'enter'],
  ['closed', 'animate-out', 'exit'],
  ['open', 'animate-collapsible-down', 'collapsible-down'],
  ['closed', 'animate-collapsible-up', 'collapsible-up'],
]) {
  test(utility + ' 编译为状态动画，减弱动态效果时同一类立即完成', () => {
    const selector = '.data-[state=' + state + ']:' + utility
    const active = normal.get(selector + '[data-state="' + state + '"]')
    assert.ok(active?.animation.includes(name), '缺失状态动画 ' + selector)
    assert.ok(keyframes.has(name), '缺失关键帧 ' + name)
    if (name.startsWith('collapsible')) {
      const heights = {}
      keyframes.get(name).walkDecls('height', d => { heights[d.parent.selector] = d.value })
      const measured = 'var(--reka-collapsible-content-height)'
      assert.deepEqual(heights, state === 'open' ? { from: '0', to: measured } : { from: measured, to: '0' })
    }
    const motion = reduced.get(selector)
    assert.equal(motion?.['animation-duration'], '1ms', '减弱动态效果未覆盖 ' + selector)
    assert.equal(parseFloat(motion['animation-delay']), 0)
  })
}

test('水平和垂直标签、文字和图标在减弱动态效果时只过渡透明度', () => {
  const transitions = props => props.transition.split(',').map(part => part.trim().split(' ')[0])
  for (const [selector, dimension] of [
    ['.tab-item-wrapper', 'width'], ['.tab-item-wrapper--vertical', 'height'],
    ['.tab-label-enter-active', 'max-width'], ['.tab-label-leave-active', 'max-width'],
    ['.tab-icon-enter-active', 'max-width'], ['.tab-icon-leave-active', 'max-width'],
  ]) {
    assert.ok(transitions(normal.get(selector)).includes(dimension), selector)
    assert.deepEqual(transitions(reduced.get(selector)), ['opacity'], selector)
  }
  assert.equal(normal.get('.tab-item-wrapper--closing')['pointer-events'], 'none')
  for (const item of ['tab-label', 'tab-icon']) {
    for (const phase of ['enter-from', 'leave-to']) {
      const collapsed = normal.get('.' + item + '-' + phase)
      assert.equal(collapsed['max-width'], '0')
      assert.ok(parseFloat(collapsed['margin-left']) < 0)
    }
  }
})

test('批量关闭共用一次动画，保留固定标签，双击单个关闭只发一次 IPC', async () => {
  const delays = []
  const closed = []
  const { useTabStore } = load('src/stores/tab.ts', {
    vue, pinia,
    './page': { usePageStore: () => ({ pages: [] }) },
    './container': { useContainerStore: () => ({}) },
    './workspace': { useWorkspaceStore: () => ({}) },
    './sniffer': { useSnifferStore: () => ({ onTabClosed() {} }) },
    './split': { useSplitStore: () => ({ handleTabClosed() {} }) },
  }, {
    localStorage: { getItem: () => null },
    window: { api: { tab: { close: id => closed.push(id) } } },
    setTimeout(fn, delay) { delays.push(delay); queueMicrotask(fn) },
  })
  const store = useTabStore(pinia.createPinia())
  store.tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', pinned: true }]
  const batch = store.closeOtherTabs('a')
  assert.deepEqual([...store.closingTabIds], ['b', 'c'])
  assert.equal(closed.length, 0)
  await batch
  assert.deepEqual(delays, [150])
  await Promise.all([store.closeTab('a'), store.closeTab('a')])
  assert.deepEqual(closed, ['b', 'c', 'a'])
  assert.equal(store.closingTabIds.size, 0)
})

test('默认按钮按压轻缩，过渡明确包含独立的 scale 属性', () => {
  const { buttonVariants } = load('src/components/ui/button/index.ts', { 'class-variance-authority': { cva } })
  const classes = buttonVariants().split(/\s+/)
  const scale = classes.map(name => normal.get('.' + name + ':active')?.scale).find(Boolean)
  assert.ok(Number(scale) >= 0.95 && Number(scale) <= 0.98)
  const properties = classes.map(name => normal.get('.' + name)?.['transition-property']).filter(Boolean)
  assert.ok(properties.some(value => value.split(/,\s*/).includes('scale')))
  assert.ok(!properties.includes('all'))
})
