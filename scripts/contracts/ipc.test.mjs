import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// 运行真实注册函数和 contextBridge 入口，隔离 Electron、磁盘、网络等服务。
const compiled = new Map()
function loadIpc() {
  const world = {}
  const ipcRenderer = new EventEmitter()
  const handles = new Set()
  const listeners = new Set()
  const register = channels => (name, callback) => {
    assert.equal(typeof name, 'string')
    assert.ok(!channels.has(name), `重复注册 ${name}`)
    assert.equal(typeof callback, 'function', name)
    channels.add(name)
  }
  const mocks = {
    path,
    electron: {
      ipcRenderer,
      ipcMain: { handle: register(handles), on: register(listeners) },
      contextBridge: { exposeInMainWorld: (name, api) => { world[name] = api } },
      app: Object.assign(new EventEmitter(), { getPath: () => '.' }),
      nativeTheme: {},
    },
    '../composables/useAutoUpdater': { getAutoUpdater: () => ({}) },
    '../services/store': {
      migrateContainersToPages() {},
      migrateTabContainerIdToPageId() {},
      getNativeThemeSource: () => 'system',
    },
  }
  function load(file, followLocal = true) {
    if (!compiled.has(file.href)) {
      const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      })
      compiled.set(file.href, new Function('exports', 'require', 'process', outputText))
    }
    const exports = {}
    const require = id => {
      if (followLocal && id.startsWith('./')) {
        return load(new URL(`${id}.ts`, file))
      }
      return mocks[id] ?? {}
    }
    compiled.get(file.href)(exports, require, { contextIsolated: true })
    return exports
  }
  const root = new URL('../../', import.meta.url)
  load(new URL('electron/ipc/index.ts', root)).registerIpcHandlers()
  load(new URL('electron/ipc/download.ts', root)).registerDownloadIpcHandlers()
  load(new URL('electron/ipc/profile.ts', root)).registerProfileIpcHandlers(() => null)
  load(new URL('electron/services/tray-window.ts', root), false)
  load(new URL('electron/floating-ball-preload.ts', root))
  load(new URL('preload/index.ts', root))
  const calls = []
  const subscriptions = { on: callback => world.api.on('tab:focused', callback) }
  for (const [name, group] of Object.entries(world.api)) {
    if (name === 'on') continue
    if (typeof group === 'function') {
      calls.push(group)
      continue
    }
    for (const [method, call] of Object.entries(group)) {
      if (/^on[A-Z]/.test(method)) subscriptions[`${name}.${method}`] = call
      else calls.push(call)
    }
  }
  return { world, ipcRenderer, handles, listeners, calls, subscriptions }
}

test('真实 preload 方法和主进程注册表双向匹配，包括悬浮球', async t => {
  const { world, ipcRenderer, handles, listeners, calls } = loadIpc()
  const invoked = new Set()
  const sent = new Set()
  ipcRenderer.invoke = async name => invoked.add(name)
  ipcRenderer.send = name => { sent.add(name) }
  for (const call of calls) await call()
  world.floatingBall.send('pointer-down', 1, 2)
  // 独立调试器遗留接口，不能为了通过检查将它们自动暴露给页面。
  const mainOnly = ['debugger:get-target-info', 'debugger:export-action-run']
  assert.deepEqual(invoked, new Set([...handles].filter(name => !mainOnly.includes(name))))
  assert.deepEqual(sent, listeners)
  t.diagnostic(`${invoked.size} invoke/handle, ${sent.size} send/on`)
})

test('隔离上下文只转发事件数据，取消订阅只移除自己的监听器', t => {
  const { ipcRenderer, subscriptions } = loadIpc()
  for (const [name, subscribe] of Object.entries(subscriptions)) {
    const received = []
    const off = subscribe((...args) => received.push(args))
    const [channel] = ipcRenderer.eventNames()
    if (name === 'on') assert.equal(channel, 'on:tab:focused')
    const event = { sender: ipcRenderer }
    ipcRenderer.emit(channel, event, 42, 'payload')
    assert.equal(received.length, 1, name)
    assert.ok(!received[0].includes(event), name)
    if (name === 'on') assert.deepEqual(received[0], [42, 'payload'])
    const offOther = subscribe(() => {})
    off()
    assert.equal(ipcRenderer.listenerCount(channel), 1, name)
    ipcRenderer.emit(channel, event, 42)
    assert.equal(received.length, 1, name)
    offOther()
    assert.deepEqual(ipcRenderer.eventNames(), [], name)
  }
  t.diagnostic(`${Object.keys(subscriptions).length} subscriptions`)
})

test('扩展安装失败也要释放进度监听器，且仅转发当前请求的进度', async () => {
  const { world: { api }, ipcRenderer } = loadIpc()
  const progress = []
  ipcRenderer.invoke = async (_, url, requestId) => {
    for (const id of ['another', requestId]) {
      ipcRenderer.emit('extension:download-progress', {}, { requestId: id, received: 1, total: 2 })
    }
    throw new Error('install failed')
  }
  await assert.rejects(api.extension.installFromWebStore('test', item => progress.push(item)), /install failed/)
  assert.deepEqual(progress, [{ received: 1, total: 2 }])
  assert.deepEqual(ipcRenderer.eventNames(), [])
})
