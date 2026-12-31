import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import * as zod from 'zod'
import { load } from '../../../scripts/contracts/load.mjs'

async function fixture(t, legacy = false) {
  const base = 'electron/services/mcp/'
  const bus = new EventEmitter()
  const spaces = load(base + 'spaces.ts', { '../plugin-event-bus': { pluginEventBus: bus } })
  const actions = [], reads = [], events = []
  const io = { reads: 0, writes: 0 }
  const ids = ['workspace', 't1']
  const store = load('electron/services/store.ts', {
    './plugin-event-bus': { pluginEventBus: bus },
    crypto: { randomUUID: () => ids.shift() ?? randomUUID() },
    'electron-store': class {
      constructor({ defaults }) { this.data = structuredClone(defaults) }
      get store() { io.reads++; return structuredClone(this.data) }
      get(key, fallback) { io.reads++; return structuredClone(this.data[key] ?? fallback) }
      set(key, value) { io.writes++; Object.assign(this.data, structuredClone(typeof key === 'string' ? { [key]: value } : key)) }
    }
  })
  const deps = { zod, '../spaces': spaces, electron: { screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) } } }
  const page = load(base + 'page-actions.ts', { zod })
  const tools = load(base + 'tools/index.ts', {
    ...Object.fromEntries(['tab', 'query', 'window', 'cdp', 'browser'].map(name => [
      './' + name, load(base + 'tools/' + name + '.ts', {
        ...deps, '../page-actions': {
          actionSchema: page.actionSchema, clearPointer() {},
          runAction: async (_, action, check) => { check(); actions.push(action) },
          snapshot: async (_, limit) => { reads.push(limit); return '@1.0 button 查看' }
        }
      })
    ]))
  })
  const wc = {
    getURL: () => 'https://example.test/path?token=hidden',
    getTitle: () => '测试', executeJavaScriptInIsolatedWorld: async () => '640x400',
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    capturePage: async () => ({
      getSize: () => ({ width: 640, height: 400 }), isEmpty: () => false, toJPEG: () => Buffer.from('test')
    })
  }
  const ctx = {
    sessionId: 'test',
    store,
    webviewManager: {
      agentPage: async () => wc, getWebContents: () => wc,
      capturePreview: () => wc.capturePage(),
      ensureWebContentsForTab() {}, registerPendingView() {}, setAgentActive() {},
      destroyView: tabId => { actions.push(['destroy', tabId]); bus.emit('tab:closed', { tabId }) },
      navigate: () => actions.push('legacy')
    },
    mainWindow: { getBounds: () => ({}), isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } }
  }
  const server = new McpServer({ name: 'sessionbox-test', version: '1' })
  const count = (legacy ? tools.registerAllTools : tools.registerBrowserTools)(server, ctx)
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'agent', version: '1' })
  await server.connect(local)
  await client.connect(remote)
  t.after(() => Promise.all([client.close(), server.close()]))
  const call = (name, args) => client.callTool({ name, arguments: args })
  const schema = (await client.listTools()).tools
  assert.equal(schema.length, count)
  return { schema, call, reads, actions, wc, spaces: spaces.agentSpaces, store, events, ctx, io }
}

const create = { op: 'create', title: '测试', url: 'https://example.test' }

function menu({ ctx, spaces }, sender = ctx.mainWindow.webContents, frame = {}) {
  const handlers = new Map()
  ctx.mainWindow.webContents.mainFrame ??= frame
  const electron = {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    ipcRenderer: { invoke: async (name, ...args) => handlers.get(name)({ sender, senderFrame: frame }, ...args) }
  }
  load('electron/ipc/mcp.ts', {
    electron,
    '../services/mcp/spaces': { agentSpaces: spaces },
    '../services/store': ctx.store,
    '../services/webview-manager': { webviewManager: { ...ctx.webviewManager, getMainWindow: () => ctx.mainWindow } }
  }).registerMcpIpcHandlers()
  return load('preload/namespaces/mcp.ts', { electron }).createMcpApi()
}

test('批量清理只删除已结束的安全工作区，保留运行和接管任务，一次读写并推送全部 ID', async t => {
  const f = await fixture(t)
  const { spaces, store, ctx, events, actions, io } = f
  const api = menu(f)
  const start = (sessionId = 'test') => spaces.create({ ...ctx, sessionId }, create, () => {})
  const running = start()
  const takeover = start()
  spaces.handoff(takeover)
  const finished = start()
  spaces.finish(finished)
  const stopped = start()
  spaces.control(stopped.workspace.id, 'stop')
  const offline = start('offline')
  spaces.disconnect('offline')
  const empty = store.createAgentWorkspace('空')
  const user = store.createWorkspace('用户', '#fff')
  const protectedIds = []
  for (const kind of ['group', 'default', 'pinned', 'page', 'multi']) {
    const { id } = store.createAgentWorkspace(kind)
    protectedIds.push(id)
    store.createTab({ workspaceId: id, pinned: kind === 'pinned', pageId: kind === 'page' ? 'p' : '' })
    if (kind === 'group') store.createGroup('保留', undefined, id)
    if (kind === 'multi') store.createTab({ workspaceId: id })
    if (kind === 'default') store.setDefaultWorkspaceId(id)
  }
  store.setSplitState(finished.workspace.id, { panes: [] })
  store.setSplitState(running.workspace.id, { panes: [] })
  await assert.rejects(menu(f, {}).clearFinishedWorkspaces(), /Invalid sender/)
  await assert.rejects(menu(f).clearFinishedWorkspaces(), /Invalid sender/)
  events.length = io.reads = io.writes = 0
  assert.deepEqual(await api.clearFinishedWorkspaces(), { deleted: 4, skipped: 5 })
  assert.deepEqual(io, { reads: 1, writes: 1 })
  const removed = [finished, stopped, offline]
  const workspaceIds = [...removed.map(t => t.workspace.id), empty.id]
  assert.deepEqual(events, [
    ['on:mcp:deleted', { workspaceIds }], ...removed.map(t => ['on:tab:removed', t.tab.id])
  ])
  assert.deepEqual(actions, removed.map(t => ['destroy', t.tab.id]))
  assert.deepEqual(spaces.list(), [running.state, takeover.state])
  assert.deepEqual(store.listWorkspaces().map(w => w.id), [
    '__default__', running.workspace.id, takeover.workspace.id, user.id, ...protectedIds
  ])
  assert.equal(store.listTabs().length, 8)
  assert.equal(store.getSplitState(finished.workspace.id), null)
  assert.deepEqual(store.getSplitState(running.workspace.id), { panes: [] })
  assert.throws(() => spaces.delete(ctx, finished.id), /connection/)
  events.length = 0
  assert.deepEqual(await api.clearFinishedWorkspaces(), { deleted: 0, skipped: 5 })
  assert.equal(io.writes, 1)
  assert.deepEqual(events, [])
})

test('主窗口快捷删除运行、接管、结束、停止、断连任务，撤销控制并同步界面', async t => {
  const f = await fixture(t)
  const { call, spaces, store, actions, events } = f
  const api = menu(f)
  for (const mode of ['running', 'takeover', 'finish', 'stop', 'disconnect']) {
    const { space } = JSON.parse((await call('browser_space', create)).content[0].text)
    const [{ workspaceId, tabId }] = spaces.list()
    const task = spaces.get('test', space)
    let pending
    if (mode === 'running') pending = spaces.run(task, () => new Promise(() => {}))
    if (mode === 'finish') spaces.finish(task)
    if (mode === 'disconnect') spaces.disconnect('test')
    if (mode === 'takeover' || mode === 'stop') spaces.control(workspaceId, mode)
    await api.deleteWorkspace(workspaceId)
    if (pending) await assert.rejects(pending, /stopped/)
    assert.equal(spaces.list().length, 0)
    assert.equal(store.listTabs().length, 0)
    assert.equal(store.listWorkspaces().length, 1)
    assert.deepEqual(actions.at(-1), ['destroy', tabId])
    assert.deepEqual(events.slice(-2), [['on:mcp:deleted', { workspaceId }], ['on:tab:removed', tabId]])
    assert.throws(() => spaces.delete(f.ctx, space), /connection/)
  }
})

test('主窗口可清理空工作区与旧版 Agent 单标签工作区', async t => {
  const f = await fixture(t)
  const { call, spaces, store, actions, events } = f
  const api = menu(f)
  await call('browser_space', create)
  spaces.disconnect('test')
  store.deleteTab('t1')
  await api.deleteWorkspace('workspace')
  assert.deepEqual(events.at(-1), ['on:mcp:deleted', { workspaceId: 'workspace' }])
  assert.deepEqual(actions, [])
  const old = store.createAgentWorkspace('旧工作区')
  const tab = store.createTab({ workspaceId: old.id, pageId: '' })
  await api.deleteWorkspace(old.id)
  assert.deepEqual(actions.at(-1), ['destroy', tab.id])
})

test('快捷删除仅允许主窗口主框架调用，保护用户工作区及默认、分组、多标签、关联和固定内容', async t => {
  const f = await fixture(t)
  const { call, store, spaces, actions } = f
  const api = menu(f)
  await call('browser_space', create)
  await assert.rejects(menu(f, {}).deleteWorkspace('workspace'), /Invalid sender/)
  await assert.rejects(menu(f).deleteWorkspace('workspace'), /Invalid sender/)
  await assert.rejects(api.deleteWorkspace(store.createWorkspace('用户', '#fff').id), /Agent/)
  await assert.rejects(api.deleteWorkspace('__default__'), /Agent/)
  store.setDefaultWorkspaceId('workspace')
  await assert.rejects(api.deleteWorkspace('workspace'), /默认/)
  store.setDefaultWorkspaceId('__active__')
  const extra = store.createTab({ workspaceId: 'workspace' })
  await assert.rejects(api.deleteWorkspace('workspace'), /标签/)
  store.deleteTab(extra.id)
  store.updateTab('t1', { pinned: true })
  await assert.rejects(api.deleteWorkspace('workspace'), /固定/)
  store.updateTab('t1', { pinned: false, pageId: 'user-content' })
  await assert.rejects(api.deleteWorkspace('workspace'), /标签/)
  store.updateTab('t1', { pageId: '' })
  store.createGroup('保留', undefined, 'workspace')
  await assert.rejects(api.deleteWorkspace('workspace'), /分组/)
  assert.equal(spaces.list().length, 1)
  assert.equal(store.listWorkspaces().length, 3)
  assert.equal(store.listTabs().length, 1)
  assert.deepEqual(actions, [])
})

test('Agent 可以清理本连接的任务或已完成工作区，同步移除标签与分屏状态', async t => {
  const { call, spaces, store, events, actions } = await fixture(t)
  for (const finish of [true, false]) {
    const result = await call('browser_space', create)
    const { space } = JSON.parse(result.content[0].text)
    const [{ workspaceId, tabId }] = spaces.list()
    const workspace = store.listWorkspaces().find(w => w.id === workspaceId)
    assert.equal(workspace.source, 'agent')
    store.setSplitState(workspaceId, { panes: [] })
    if (finish) {
      await call('browser_space', { op: 'finish', space })
      assert.equal(spaces.list().length, 0)
      assert.equal(store.listTabs().length, 1)
      assert.equal((await call('browser_page', { space })).isError, true)
    }
    assert.equal((await call('browser_space', { op: 'delete', space })).content[0].text, 'ok')
    assert.deepEqual(actions.at(-1), ['destroy', tabId])
    assert.equal(spaces.list().length, 0)
    assert.equal(store.listTabs().length, 0)
    assert.equal(store.getSplitState(workspaceId), null)
    // 切换到剩余工作区时，渲染进程可能刚发出上一个工作区的布局保存请求。
    store.setSplitState(workspaceId, { panes: [] })
    assert.equal(store.getSplitState(workspaceId), null)
    assert.deepEqual(store.listWorkspaces().map(w => w.id), ['__default__'])
    assert.deepEqual(events.slice(-2), [['on:mcp:deleted', { workspaceId }], ['on:tab:removed', tabId]])
    assert.equal((await call('browser_space', { op: 'delete', space })).isError, true)
  }
})

test('用户工作区、接管、停止、断连及其他连接均禁止 Agent 删除', async t => {
  const { call, spaces, store, ctx, actions } = await fixture(t)
  const remove = space => call('browser_space', { op: 'delete', space })
  await call('browser_space', create)
  const user = store.createWorkspace('用户', '#fff', undefined, 'agent')
  store.updateWorkspace(user.id, { source: 'agent', id: 'workspace' })
  assert.equal(store.listWorkspaces().find(w => w.id === user.id).source, 'user')
  assert.throws(() => store.deleteAgentWorkspace(user.id, 't1'), /protected/i)
  assert.throws(() => store.deleteAgentWorkspace('__default__', 't1'), /protected/i)
  assert.equal((await remove(user.id)).isError, true)
  assert.throws(() => spaces.delete({ ...ctx, sessionId: 'other' }, 's1'), /connection/)
  spaces.control('workspace', 'takeover')
  assert.equal((await remove('s1')).isError, true)
  spaces.control('workspace', 'stop')
  assert.equal((await remove('s1')).isError, true)
  await call('browser_space', create)
  await call('browser_space', { op: 'finish', space: 's2' })
  assert.throws(() => spaces.delete({ ...ctx, sessionId: 'other' }, 's2'), /connection/)
  spaces.disconnect('test')
  assert.equal((await remove('s2')).isError, true)
  assert.equal(store.listWorkspaces().length, 4)
  assert.equal(store.listTabs().length, 2)
  assert.deepEqual(actions, [])
})

test('用户在任务工作区新增内容、固定或移走任务标签后，拒绝整个删除操作', async t => {
  const { call, store, actions } = await fixture(t)
  await call('browser_space', create)
  const remove = () => call('browser_space', { op: 'delete', space: 's1' })
  store.setDefaultWorkspaceId('workspace')
  assert.equal((await remove()).isError, true)
  store.setDefaultWorkspaceId('__active__')
  store.updateTab('t1', { workspaceId: '__default__' })
  assert.equal((await remove()).isError, true)
  store.updateTab('t1', { workspaceId: 'workspace', pinned: true })
  assert.equal((await remove()).isError, true)
  store.updateTab('t1', { pinned: false })
  const extra = store.createTab({ workspaceId: 'workspace' })
  assert.equal((await remove()).isError, true)
  store.deleteTab(extra.id)
  store.createGroup('保留', undefined, 'workspace')
  assert.equal((await remove()).isError, true)
  assert.equal(store.listGroups()[0].workspaceId, 'workspace')
  assert.equal(store.listWorkspaces().length, 2)
  assert.equal(store.listTabs().length, 1)
  assert.deepEqual(actions, [])
})

test('后台页可通过工作区预览截图，无画面时提示先显示，仍可读文本', async t => {
  const { call, wc, ctx } = await fixture(t)
  await call('browser_space', create)
  const capture = wc.capturePage
  wc.capturePage = async () => { throw Error('Current display surface not available for capture') }
  const result = await call('browser_page', { space: 's1', view: 'image' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /browser_space show/)
  assert.match((await call('browser_page', { space: 's1' })).content[0].text, /查看/)
  ctx.webviewManager.capturePreview = capture
  const image = await call('browser_page', { space: 's1', view: 'image' })
  assert.equal(image.content.at(-1).type, 'image')
})

test('精简入口只传两个工具定义，动作批量执行且只读一次，图片按需走 MCP image', async t => {
  const { schema, call, reads, actions, spaces } = await fixture(t)
  const legacy = await fixture(t, true)
  const old = legacy.schema.filter(tool => !tool.name.startsWith('browser_'))
  assert.equal(schema.length, 2)
  assert.equal(old.length, 25)
  const sizes = [old, schema].map(data => Buffer.byteLength(JSON.stringify(data)))
  t.diagnostic('tools/list 旧工具与精简工具字节数 ' + sizes.join(' → '))
  assert.ok(sizes[1] < sizes[0] / 2)
  const created = await call('browser_space', create)
  assert.match(created.content[0].text, /s1/)
  const batch = [{ op: 'fill', ref: '@1.0', text: 'example' }, { op: 'press', key: 'Enter' }]
  const result = await call('browser_page', { space: 's1', actions: batch, limit: 300 })
  assert.deepEqual(actions, batch)
  assert.deepEqual(reads, [300])
  assert.match(result.content[0].text, /查看/)
  assert.doesNotMatch(result.content[0].text, /hidden/)
  const silent = await call('browser_page', { space: 's1', actions: [{ op: 'scroll', dy: 100 }], view: 'none' })
  assert.equal(silent.content[0].text, 'ok')
  const image = await call('browser_page', { space: 's1', view: 'image' })
  assert.equal(image.content.at(-1).type, 'image')
  assert.deepEqual(reads, [300])
  const handoff = await call('browser_space', { op: 'handoff', space: 's1' })
  assert.match(handoff.content[0].text, /user/)
  assert.equal((await call('browser_page', { space: 's1' })).isError, true)
  spaces.control('workspace', 'resume')
  assert.match((await call('browser_page', { space: 's1' })).content[0].text, /查看/)
  await call('browser_space', { op: 'finish', space: 's1' })
  assert.equal((await call('browser_page', { space: 's1' })).isError, true)
})

test('旧 SSE 工具也遵守任务控制权', async t => {
  const { call, actions } = await fixture(t, true)
  await call('browser_space', create)
  await call('browser_space', { op: 'handoff', space: 's1' })
  const result = await call('navigate_tab', { tabId: 't1', url: 'https://example.test/' })
  assert.match(result.content[0].text, /Protected/)
  assert.deepEqual(actions, [])
})
