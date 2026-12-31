import assert from 'node:assert/strict'
import test from 'node:test'
import * as pinia from 'pinia'
import * as vue from 'vue'
import { load } from '../../scripts/contracts/load.mjs'

const workspace = { id: 'w1', title: '调研' }
const tab = { id: 't1', workspaceId: workspace.id }
const space = { workspaceId: workspace.id, tabId: tab.id, title: workspace.title, control: 'agent' }

function fixture(spaces = []) {
  const listeners = new Map()
  const root = pinia.createPinia()
  const { useWorkspaceStore } = load('src/stores/workspace.ts', { vue, pinia }, {
    window: { api: {} }, localStorage: { getItem: () => null, setItem() {} }
  })
  const workspaceStore = useWorkspaceStore(root)
  workspaceStore.activeWorkspaceId = 'w0'
  const tabStore = {
    tabs: [], activeTabId: 't0',
    clearTabGroupFilter() {},
    switchTab(id) { this.activeTabId = id }
  }
  const api = {
    on(event, fn) {
      assert.ok(!listeners.has(event), '不重复订阅')
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
    mcp: { getStatus: async () => ({ running: true }), listSpaces: () => spaces }
  }
  const { useMcpStore } = load('src/stores/mcp.ts', {
    vue, pinia,
    './workspace': { useWorkspaceStore: () => workspaceStore },
    './tab': { useTabStore: () => tabStore }
  }, { window: { api } })
  return { store: useMcpStore(root), listeners, workspaceStore, tabStore }
}

test('后台新增保留焦点，转至任务时准确切换工作区和标签，不重复添加', async () => {
  const { store, listeners, workspaceStore, tabStore } = fixture()
  await store.init()
  await store.init()
  const open = listeners.get('mcp:open')
  await open({ workspace, tab, activate: false })
  assert.equal(workspaceStore.activeWorkspaceId, 'w0')
  assert.equal(tabStore.activeTabId, 't0')
  assert.deepEqual(workspaceStore.workspaces, [workspace])
  assert.deepEqual(tabStore.tabs, [tab])
  await open({ workspace, tab, activate: true })
  assert.equal(workspaceStore.activeWorkspaceId, 'w1')
  assert.equal(tabStore.activeTabId, 't1')
  assert.equal(workspaceStore.workspaces.length, 1)
  assert.equal(tabStore.tabs.length, 1)
  listeners.get('mcp:deleted')({ workspaceId: 'w1' })
  assert.equal(workspaceStore.activeWorkspaceId, 'w0')
  assert.equal(workspaceStore.workspaces.length, 0)
  store.$dispose()
  assert.equal(listeners.size, 0)
})

test('接管推送优先于延迟到达的旧状态，停止后清空', async () => {
  let resolve
  const { store, listeners } = fixture(new Promise(done => { resolve = done }))
  const ready = store.init()
  const update = listeners.get('mcp:spaces')
  update([{ ...space, control: 'user' }])
  resolve([space])
  await ready
  assert.equal(store.spaces[0].control, 'user')
  update([])
  assert.deepEqual(store.spaces, [])
  store.$dispose()
})

test('清理结束的工作区后，跳过同时被删除的历史项，直接回到保留的工作区', () => {
  const { listeners, workspaceStore, store } = fixture()
  workspaceStore.workspaces = ['w0', 'one', 'two', 'running'].map(id => ({ id }))
  for (const id of ['running', 'one', 'two']) {
    workspaceStore.activate(id)
    workspaceStore.lastTabIds.set(id, 'tab-' + id)
  }
  listeners.get('mcp:deleted')({ workspaceIds: ['two', 'one'] })
  assert.equal(workspaceStore.activeWorkspaceId, 'running')
  assert.deepEqual(workspaceStore.workspaceHistory, ['w0'])
  assert.deepEqual(workspaceStore.workspaces.map(w => w.id), ['w0', 'running'])
  assert.deepEqual([...workspaceStore.lastTabIds.keys()], ['running'])
  store.$dispose()
})
