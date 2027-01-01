import assert from 'node:assert/strict'
import test from 'node:test'
import * as pinia from 'pinia'
import * as vue from 'vue'
import { load } from '../scripts/contracts/load.mjs'

function boot(api) {
  const window = { api, location: { search: '' } }
  const root = { textContent: '' }
  const { useMcpStore } = load('src/stores/mcp.ts', {
    vue, pinia,
    './workspace': { useWorkspaceStore: () => ({}) },
    './tab': { useTabStore: () => ({}) }
  }, { window })
  let store
  load('src/main.ts', {
    pinia,
    vue: { createApp: () => ({ use: p => ({ mount() { store = useMcpStore(p) } }) }) },
    './stores/theme': { useThemeStore() {} }
  }, { window, document: { getElementById: () => root } })
  return { root, store }
}

test('缺少 Electron 桥接时显示启动提示，不挂载主界面', () => {
  const { root, store } = boot()
  assert.equal(store, undefined)
  assert.match(root.textContent, /SessionBox/)
})

test('桥接可用时正常挂载主界面', () => {
  const { store } = boot({ on: () => () => {} })
  assert.ok(store)
  store.$dispose()
})
