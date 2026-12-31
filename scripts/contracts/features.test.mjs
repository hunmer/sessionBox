import assert from 'node:assert/strict'
import * as path from 'node:path'
import test from 'node:test'
import * as pinia from 'pinia'
import * as vue from 'vue'
import { load } from './load.mjs'

test('停用其他插件不关闭 Midjourney 正在使用的会话网关，最后一个插件卸载时只关闭一次', () => {
  let stops = 0
  const { createPluginContext } = load('electron/services/plugin-context.ts', {
    './store': { getSessionApiSettings: () => ({ port: 19100, token: '' }) },
    './session-service': { startSessionApiServer() {}, stopSessionApiServer() { stops++ } },
  })
  const chat = createPluginContext({ id: 'sessionbox.chatglm-api' })
  const mj = createPluginContext({ id: 'sessionbox.midjourney-api' })
  chat.context.sessionServer.start()
  mj.context.sessionServer.start()
  mj.context.sessionServer.start()
  chat.context.sessionServer.stop()
  chat.cleanupEvents()
  assert.equal(stops, 0)
  mj.cleanupEvents()
  mj.cleanupEvents()
  assert.equal(stops, 1)
  chat.context.sessionServer.start()
  chat.context.sessionServer.stop()
  assert.equal(stops, 2)
})

test('重启保留系统下载历史，未完成任务标记中断并写回', () => {
  const saved = { tasks: [
    { gid: 'sys_1', status: 'complete', downloadSpeed: 0 },
    { gid: 'sys_2', status: 'active', downloadSpeed: 32 },
    { gid: 'sys_3', status: 'paused', downloadSpeed: 0 },
  ] }
  class JsonStore {
    get(key) { return structuredClone(saved[key]) }
    set(key, value) { saved[key] = structuredClone(value) }
  }
  const { getTasks } = load('electron/services/system-downloads.ts', {
    path, electron: { app: { getPath: () => 'memory' } }, '../utils/json-store': { JsonStore },
  })
  const tasks = getTasks()
  assert.deepEqual(tasks.map(t => [t.gid, t.status, t.downloadSpeed]), [
    ['sys_3', 'error', 0], ['sys_2', 'error', 0], ['sys_1', 'complete', 0],
  ])
  assert.deepEqual(saved.tasks, tasks)
})

test('系统和 aria2 下载按字节合并进度，失败不计入，只有活动任务贡献速度', () => {
  const { useDownloadStore } = load('src/stores/download.ts', { pinia, vue }, { window: { api: {} } })
  const store = useDownloadStore(pinia.createPinia())
  assert.equal(store.downloadSummary.progress, 0)
  store.activeTasks = [{ status: 'active', totalLength: 100, completedLength: 50, downloadSpeed: 20 }]
  store.systemTasks = [
    { status: 'active', totalLength: 800, completedLength: 200, downloadSpeed: 30 },
    { status: 'paused', totalLength: 100, completedLength: 50, downloadSpeed: 5 },
    { status: 'error', totalLength: 1000, completedLength: 0 },
  ]
  assert.deepEqual(store.downloadSummary, { active: 2, waiting: 1, error: 1, totalSpeed: 50, progress: 30 })
})

test('文件夹搜索忽略大小写，子命中保留父链，父命中保留所有后代', () => {
  const { filterNodes, flattenVisible } = load('src/components/ui/folder-tree/types.ts')
  const nodes = [{ id: 'root', label: 'Root', children: [
    { id: 'folder', label: 'Folder', children: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] },
    { id: 'other', label: 'Other' },
  ] }]
  const search = query => flattenVisible(filterNodes(nodes, query), () => true).map(node => node.id)
  assert.deepEqual(search('ALP'), ['root', 'folder', 'a'])
  assert.deepEqual(search('folder'), ['root', 'folder', 'a', 'b'])
  assert.deepEqual(search('root'), ['root', 'folder', 'a', 'b', 'other'])
  assert.deepEqual(search('none'), [])
})

test('离线站点偏好导入去重并保留值中的等号，单项写入失败不影响其余项', async () => {
  const handlers = new Map()
  const writes = []
  const reloads = []
  const cookies = {
    async set(entry) {
      if (entry.name === 'layout') throw new Error('模拟写入失败')
      writes.push(entry)
    },
  }
  const webviewManager = {
    getWebContents: id => ({
      getURL: () => id === 'internal' ? 'sessionbox://history' : 'https://local.test/ui',
      session: { cookies },
    }),
    reload: id => reloads.push(id),
  }
  load('electron/ipc/site-data.ts', {
    electron: { ipcMain: { handle: (name, handler) => handlers.set(name, handler) } },
    '../services/webview-manager': { webviewManager },
  }).registerSiteDataIpc()
  const apply = handlers.get('siteData:importCookies')
  assert.equal((await apply(null, 'internal', 'theme=light')).success, false)
  const result = await apply(null, 'tab', 'theme=dark; layout=grid\n# ignored=x\nbad\ntheme=light; view=size=wide')
  assert.deepEqual(result, { success: true, count: 2, skipped: 1 })
  const origin = { url: 'https://local.test', path: '/', secure: true }
  assert.deepEqual(writes, [
    { ...origin, name: 'theme', value: 'light' }, { ...origin, name: 'view', value: 'size=wide' },
  ])
  assert.deepEqual(reloads, ['tab'])
})
