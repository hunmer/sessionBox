import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import * as acorn from 'acorn'
import * as zod from 'zod'
import { load } from '../../../scripts/contracts/load.mjs'

async function fixture(t, legacy = false, userData) {
  const { structuredClone } = globalThis
  const base = 'electron/services/mcp/'
  const bus = new EventEmitter()
  const spaces = load(base + 'spaces.ts', { '../plugin-event-bus': { pluginEventBus: bus } })
  const actions = [], reads = [], events = [], actionCursors = []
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
  const deps = {
    zod, '../spaces': spaces, 'node:fs/promises': { mkdir, writeFile }, 'node:path': { join },
    electron: {
      app: { getPath: key => { assert.equal(key, 'userData'); return userData } },
      screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) }
    }
  }
  deps['../workflow-draft'] = load(base + 'workflow-draft.ts', { ...deps, 'node:crypto': { randomUUID } })
  const script = load('electron/services/script-recording.ts', {
    'node:crypto': { randomUUID }, 'node:fs/promises': { mkdir, writeFile, readFile, readdir }, 'node:path': { join },
    './recording-links': { getActionPresetDir: () => join(userData, 'action-presets') }
  })
  deps['./script'] = load(base + 'tools/script.ts', { ...deps, '../../script-recording': script })
  const session = load(base + 'debug-session.ts', {
    './network-capture': load(base + 'network-capture.ts'), './format-script': load(base + 'format-script.ts', { acorn })
  })
  deps['./debug'] = load(base + 'tools/debug.ts', { ...deps, '../debug-session': session })
  const page = load(base + 'page-actions.ts', { zod })
  const tools = load(base + 'tools/index.ts', {
    ...Object.fromEntries(['tab', 'query', 'window', 'cdp', 'browser'].map(name => [
      './' + name, load(base + 'tools/' + name + '.ts', {
        ...deps, '../page-actions': {
          actionSchema: page.actionSchema, clearPointer() {},
          runAction: async (_, action, check, _scale, cursor, _mode, record) => {
            check()
            if (record && (action.ref || action.x != null)) {
              const editable = action.op === 'fill'
              record({ locator: { tag: editable ? 'input' : 'button', id: editable ? 'subject' : 'go' },
                field: editable ? { label: '标题', type: 'text', required: false } : undefined })
            }
            if (action.text === 'reject') throw Error('failed input')
            actions.push(action)
            actionCursors.push(cursor)
          },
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
  return { schema, call, reads, actions, actionCursors, wc, spaces: spaces.agentSpaces, store, events, ctx, io }
}

const create = { op: 'create', title: '测试', url: 'https://example.test' }

test('保存当前任务的成功操作，自动取字段，不保存输入、令牌和临时引用，重复调用不覆盖', async t => {
  const userData = await mkdtemp(join(tmpdir(), 'sessionbox-preset-'))
  t.after(() => rm(userData, { recursive: true, force: true }))
  const { call, spaces, actions, events, reads, ctx } = await fixture(t, false, userData)
  const save = space => call('browser_space', { op: 'save_preset', space, title: '整理资料' })
  for (const invalid of [undefined, '../other']) assert.equal((await save(invalid)).isError, true)
  assert.deepEqual(await readdir(userData), [])
  await call('browser_space', create)
  assert.equal((await save('s1')).isError, true)
  const exec = steps => call('browser_page', { space: 's1', actions: steps, view: 'none' })
  await exec([{ op: 'fill', text: '输入原文', ref: '@1.a' }, { op: 'click', x: 130, y: 196 }])
  assert.equal((await exec([{ op: 'fill', text: 'reject', ref: '@1.b' }])).isError, true)
  ctx.sessionId = 'guest'
  assert.equal((await save('s1')).isError, true)
  ctx.sessionId = 'test'
  actions.length = events.length = 0
  const result = JSON.parse((await save('s1')).content[0].text)
  assert.equal(result.created, true)
  assert.deepEqual([...actions, ...events, ...reads], [])
  const dir = join(userData, 'action-presets')
  const path = join(dir, result.id + '.json')
  const raw = await readFile(path, 'utf8')
  const preset = JSON.parse(raw)
  assert.equal(preset.id, result.id)
  assert.equal(preset.type, 'sessionbox-action-preset')
  assert.equal(preset.name, '整理资料')
  assert.equal(preset.initialUrl, 'https://example.test/path')
  assert.equal(preset.stepCount, 2)
  assert.deepEqual(preset.steps.map(s => s.type), ['fill','click'])
  assert.equal(preset.steps[0].field, preset.fields[0].key)
  assert.equal(preset.fields[0].label, '标题')
  assert.doesNotMatch(raw, /输入原文|hidden|reject|@1|"x":|"y":/)
  const edited = JSON.stringify({ ...preset, name: '自定义名称' })
  await writeFile(path, edited)
  await call('browser_space', { op: 'finish', space: 's1' })
  assert.equal(JSON.parse((await save('s1')).content[0].text).created, false)
  assert.equal(await readFile(path, 'utf8'), edited)
  assert.deepEqual(await readdir(dir), [result.id + '.json'])
  spaces.disconnect('test')
  assert.equal((await save('s1')).isError, true)
})

test('保存流程能指定同源结果页和成功失败提示，去掉查询参数，拒绝错误的确认条件', async t => {
  const userData = await mkdtemp(join(tmpdir(), 'sessionbox-result-'))
  t.after(() => rm(userData, { recursive: true, force: true }))
  const { call } = await fixture(t, false, userData)
  await call('browser_space', create)
  await call('browser_page', { space: 's1', actions: [{ op: 'click', x: 30, y: 20 }], view: 'none' })
  const save = completion => call('browser_space', { op: 'save_preset', space: 's1', title: '提交申请', completion })
  for (const completion of [{ pending: ['处理中'] }, { successUrl: 'https://other.test/' }, { successUrl: 'https://example.test/path' }]) {
    assert.equal((await save(completion)).isError, true)
  }
  const conditions = { success: ['申请成功'], failure: ['申请失败'], pending: ['处理中'] }
  const saved = JSON.parse((await save({ ...conditions, successUrl: 'https://example.test/done?token=secret' })).content[0].text)
  const raw = await readFile(join(userData, 'action-presets', saved.id + '.json'), 'utf8')
  assert.deepEqual(JSON.parse(raw).completion, { ...conditions, successUrl: 'https://example.test/done' })
  assert.doesNotMatch(raw, /secret/)
})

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

test('鼠标选项按任务隔离，默认拟人，接管、交还与点击使用相同配置', async t => {
  const { call, ctx, store, spaces, actionCursors } = await fixture(t)
  const controls = new Map()
  ctx.webviewManager.setAgentActive = (tabId, active, _onControl, cursor) => {
    if (active) controls.set(tabId, cursor)
    else controls.delete(tabId)
  }
  const click = space => call('browser_page', { space, actions: [{ op: 'click', x: 80, y: 60 }], view: 'none' })
  const defaults = { humanize: true, cursorSpeed: 1, idleMotion: true }
  const disabled = { humanize: false, cursorSpeed: 0.5, idleMotion: false }
  const fast = { humanize: true, cursorSpeed: 2, idleMotion: false }
  await call('browser_space', create)
  assert.deepEqual(controls.get('t1'), defaults)
  const tabId = store.createTab({ pageId: '', workspaceId: '__default__' }).id
  await call('browser_space', { op: 'attach', tabId, humanize: false, cursorSpeed: 0.5, idleMotion: true })
  assert.deepEqual(controls.get(tabId), disabled)
  await call('browser_space', { ...create, cursorSpeed: 2, idleMotion: false })
  await call('browser_space', { op: 'handoff', space: 's2' })
  assert.equal(controls.has(tabId), false)
  spaces.control('__default__', 'resume')
  assert.deepEqual(controls.get(tabId), disabled)
  for (const id of ['s1', 's2', 's3']) assert.equal((await click(id)).content[0].text, 'ok')
  assert.deepEqual(actionCursors, [defaults, disabled, fast])
  assert.doesNotMatch((await call('browser_space', { op: 'list' })).content[0].text, /cursorSpeed|humanize|idleMotion/)
})

test('鼠标选项校验失败不创建任务或工作区', async t => {
  const { call, store, spaces } = await fixture(t)
  for (const options of [{ cursorSpeed: 0.49 }, { cursorSpeed: 2.01 }, { humanize: 1 }, { idleMotion: 'false' }]) {
    assert.equal((await call('browser_space', { ...create, ...options })).isError, true)
  }
  assert.deepEqual(spaces.list(), [])
  assert.equal(store.listWorkspaces().length, 1)
})

test('精简入口发布两个页面工具、三个调试工具和脚本工具，动作批量执行且只读一次，图片按需走 MCP image', async t => {
  const { schema, call, reads, actions, spaces } = await fixture(t)
  const legacy = await fixture(t, true)
  const old = legacy.schema.filter(tool => !tool.name.startsWith('browser_'))
  assert.deepEqual(schema.map(tool => tool.name), ['browser_space', 'browser_page', 'browser_network', 'browser_source', 'browser_debugger', 'browser_script'])
  const core = schema.slice(0, 2)
  assert.equal(core.length, 2)
  assert.equal(old.length, 25)
  const sizes = [old, core, schema].map(data => Buffer.byteLength(JSON.stringify(data)))
  t.diagnostic('tools/list 旧工具、页面工具与含调试工具字节数 ' + sizes.join(' → '))
  assert.ok(sizes[1] < sizes[0] / 2)
  assert.ok(sizes[2] < sizes[0])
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

test('兼容 CDP 按下前沿用任务的移动配置，只发一次原始按下与释放', async t => {
  const { call, ctx, wc, store, actions, actionCursors } = await fixture(t, true)
  const tabId = store.createTab({ title: '已有页面', pageId: '', workspaceId: '__default__' }).id
  const sent = []
  ctx.webviewManager.claimUserAgentDebugger = () => false
  wc.debugger = { isAttached: () => true, sendCommand: async (_, params) => { sent.push(params); return {} } }
  await call('browser_space', { op: 'attach', tabId, cursorSpeed: 1.7 })
  const events = ['mousePressed', 'mouseReleased'].map(type => ({ type, x: 23, y: 37, button: 'right' }))
  for (const params of events) {
    const result = await call('cdp_command', { tabId, method: 'Input.dispatchMouseEvent', params })
    assert.equal(JSON.parse(result.content[0].text).success, true)
  }
  assert.deepEqual(actions, [{ op: 'click', x: 23, y: 37 }])
  assert.deepEqual(actionCursors, [{ humanize: true, cursorSpeed: 1.7, idleMotion: true }])
  assert.deepEqual(sent, events)
})

test('已有标签须显式接管才允许同连接执行 JS 和 CDP，接手、结束或断连均撤销权限', async t => {
  const { call, ctx, wc, spaces, store } = await fixture(t, true)
  const tabId = store.createTab({ title: '已有页面', pageId: '', workspaceId: '__default__' }).id
  const changes = []
  const scripts = []
  ctx.webviewManager.getActiveTabId = () => tabId
  ctx.webviewManager.setAgentActive = (id, active, onControl) => changes.push([id, active, !!onControl])
  ctx.webviewManager.claimUserAgentDebugger = () => false
  wc.executeJavaScript = async code => { scripts.push(code); return '作品数据' }
  wc.debugger = { isAttached: () => true, sendCommand: async method => { scripts.push(method); return {} } }
  const js = () => call('execute_js', { tabId, code: 'document.title' })
  const cdp = () => call('cdp_command', { tabId, method: 'Page.getLayoutMetrics' })
  const denied = async () => {
    const previous = scripts.length
    for (const op of [js, cdp]) assert.equal(JSON.parse((await op()).content[0].text).success, false)
    assert.equal(scripts.length, previous)
  }
  const attach = () => call('browser_space', { op: 'attach', tabId })
  await denied()
  const tabs = (await call('browser_space', { op: 'tabs' })).content[0].text
  assert.match(tabs, new RegExp(tabId))
  assert.doesNotMatch(tabs, /token=hidden/)
  assert.deepEqual(changes, [])
  const { space } = JSON.parse((await attach()).content[0].text)
  assert.ok(space)
  assert.deepEqual(changes, [[tabId, true, true]])
  assert.match((await js()).content[0].text, /作品数据/)
  await cdp()
  for (const method of ['Target.attachToTarget', 'Page.addScriptToEvaluateOnNewDocument']) {
    const response = await call('cdp_command', { tabId, method })
    assert.equal(JSON.parse(response.content[0].text).success, false)
  }
  assert.deepEqual(scripts, ['document.title', 'Page.getLayoutMetrics'])
  ctx.sessionId = 'other'
  await denied()
  assert.equal((await attach()).isError, true)
  ctx.sessionId = 'test'
  await call('browser_space', { op: 'handoff', space })
  await denied()
  assert.equal((await attach()).isError, true)
  spaces.control('__default__', 'resume')
  assert.match((await js()).content[0].text, /作品数据/)
  const remove = () => call('browser_space', { op: 'delete', space })
  assert.equal((await remove()).isError, true)
  await call('browser_space', { op: 'finish', space })
  await denied()
  assert.equal((await remove()).isError, true)
  assert.deepEqual(changes.at(-1), [tabId, false, false])
  await attach()
  spaces.control('__default__', 'stop')
  await denied()
  await attach()
  spaces.disconnect('test')
  await denied()
  assert.deepEqual(spaces.list(), [])
  assert.equal(store.listTabs().length, 1)
  assert.equal(store.listWorkspaces().length, 1)
})

test('截图等待期间用户接手，不再向页面注入视口查询', async t => {
  const { call, ctx, wc, spaces, store } = await fixture(t)
  const tabId = store.createTab({ pageId: '', workspaceId: '__default__' }).id
  const { space } = JSON.parse((await call('browser_space', { op: 'attach', tabId })).content[0].text)
  let injections = 0
  wc.executeJavaScriptInIsolatedWorld = async () => { injections++ }
  ctx.webviewManager.capturePreview = () => {
    spaces.control('__default__', 'takeover')
    return wc.capturePage()
  }
  assert.equal((await call('browser_page', { space, view: 'image' })).isError, true)
  assert.equal(injections, 0)
})

test('未接管时旧工具不能用脚本 URL 注入', async t => {
  const { call, actions, store } = await fixture(t, true)
  for (const name of ['navigate_tab', 'create_tab']) {
    const result = await call(name, { tabId: 'existing', url: 'javascript:void(0)' })
    assert.equal(JSON.parse(result.content[0].text).success, false)
  }
  assert.deepEqual(actions, [])
  assert.equal(store.listTabs().length, 0)
})

test('旧 SSE 工具也遵守任务控制权', async t => {
  const { call, actions } = await fixture(t, true)
  await call('browser_space', create)
  await call('browser_space', { op: 'handoff', space: 's1' })
  const result = await call('navigate_tab', { tabId: 't1', url: 'https://example.test/' })
  assert.match(result.content[0].text, /Protected/)
  assert.deepEqual(actions, [])
})

async function debugFixture(t) {
  const fixtureData = await fixture(t)
  const { wc, call } = fixtureData
  const commands = []
  let attached = false
  const debug = wc.debugger = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => { attached = true },
    detach: () => { attached = false; debug.emit('detach', {}, 'closed') },
    async sendCommand(method, params) {
      commands.push([method, params])
      if (method === 'Network.getResponseBody') return { body: 'answer', base64Encoded: false }
      if (method === 'Debugger.enable') emit('Debugger.scriptParsed', {
        scriptId: '7', url: 'https://example.test/app.js', startLine: 0, startColumn: 0, endLine: 2
      })
      if (method === 'Debugger.searchInContent') return { result: [{ lineNumber: 1, lineContent: '  submit()' }] }
      if (method === 'Debugger.getScriptSource') return { scriptSource: 'first\n  submit()\nlast' }
      if (method === 'Debugger.setBreakpoint') return { breakpointId: 'bp1', actualLocation: params.location }
      if (method === 'Runtime.getProperties') return { result: [{ name: 'count', value: { value: 42 } }] }
      if (['Debugger.stepInto', 'Debugger.stepOver', 'Debugger.stepOut', 'Debugger.resume'].includes(method)) {
        if (method !== 'Debugger.stepOver') emit('Debugger.resumed', {})
      }
      return {}
    }
  })
  const emit = (method, params) => debug.emit('message', {}, method, params)
  await call('browser_space', create)
  const tool = async (name, op, args = {}) => {
    const result = await call('browser_' + name, { space: 's1', op, ...args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return { ...fixtureData, commands, debug, emit, tool }
}

test('网络捕获按空间隔离，按需取响应，过滤敏感头并记录控制台及 WebSocket', async t => {
  const { tool, emit, commands, ctx, call, debug, spaces } = await debugFixture(t)
  await tool('network', 'start')
  emit('Network.requestWillBeSent', { requestId: '1', type: 'Fetch', request: {
    method: 'POST', url: 'https://example.test/find?token=private', headers: { Cookie: 'private', Authorization: 'private', Accept: 'text/plain' }, postData: 'test'
  }, initiator: { stack: { callFrames: [{ scriptId: '7', lineNumber: 1, columnNumber: 2 }] } } })
  emit('Network.responseReceived', { requestId: '1', response: { status: 200, headers: { 'Set-Cookie': 'private' } } })
  emit('Network.loadingFinished', { requestId: '1' })
  emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'hello' }] })
  emit('Network.webSocketCreated', { requestId: '2', url: 'wss://example.test/feed' })
  emit('Network.webSocketFrameReceived', { requestId: '2', response: { opcode: 1, payloadData: 'message' } })
  const list = await tool('network', 'list', { filter: 'find' })
  assert.equal(list.items[0].status, 200)
  const detail = await tool('network', 'detail', { requestId: '1' })
  assert.equal(detail.postData, 'test')
  assert.equal(detail.initiator[0].line, 2)
  assert.doesNotMatch(JSON.stringify([list, detail]), /private/)
  assert.equal(commands.some(([name]) => name === 'Network.getResponseBody'), false)
  assert.equal((await tool('network', 'body', { requestId: '1' })).body, 'answer')
  assert.match(JSON.stringify(await tool('network', 'console')), /hello/)
  assert.match(JSON.stringify(await tool('network', 'websocket')), /message/)
  ctx.sessionId = 'other'
  assert.ok((await call('browser_network', { space: 's1', op: 'list' })).isError)
  ctx.sessionId = 'test'
  await tool('network', 'stop')
  emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'late' }] })
  assert.doesNotMatch(JSON.stringify(await tool('network', 'console')), /late/)
  spaces.disconnect('test')
  assert.equal(debug.listenerCount('message'), 0)
  assert.equal(debug.isAttached(), false)
})

test('源码搜索、断点、调用栈、局部变量和单步，暂停及时打断页面等待，接管清理', async t => {
  const { tool, emit, commands, wc, call, debug, spaces } = await debugFixture(t)
  const search = await tool('source', 'search', { query: 'submit' })
  assert.equal(search.items[0].line, 2)
  assert.equal(search.items[0].column, 3)
  assert.equal((await tool('source', 'read', { scriptId: '7', line: 2, limit: 1 })).source, '  submit()')
  await tool('debugger', 'set', { scriptId: '7', line: 2, column: 3, condition: 'count > 0' })
  assert.deepEqual(commands.at(-1)[1], { location: { scriptId: '7', lineNumber: 1, columnNumber: 2 }, condition: 'count > 0' })
  const pause = () => emit('Debugger.paused', { reason: 'other', hitBreakpoints: ['bp1'], callFrames: [
    { functionName: 'submit', location: { scriptId: '7', lineNumber: 1, columnNumber: 2 },
      scopeChain: [{ type: 'local', object: { objectId: 'obj' } }] }
  ] })
  wc.executeJavaScriptInIsolatedWorld = async () => { pause(); return new Promise(() => {}) }
  const page = await call('browser_page', { space: 's1', view: 'image' })
  assert.match(page.content[0].text, /paused/)
  assert.equal((await tool('debugger', 'status')).frames[0].line, 2)
  assert.equal((await tool('debugger', 'variables')).items[0].value, 42)
  for (const op of ['stepInto', 'stepOver', 'stepOut', 'resume']) {
    assert.equal((await tool('debugger', op)).paused, false)
    assert.equal(commands.at(-1)[0], 'Debugger.' + op)
    pause()
  }
  spaces.control('workspace', 'takeover')
  assert.equal(debug.listenerCount('message'), 0)
  assert.ok(commands.some(([method]) => method === 'Debugger.removeBreakpoint'))
  assert.equal(commands.at(-1)[0] === 'Debugger.resume' || commands.some(([name]) => name === 'Debugger.disable'), true)
  assert.ok((await call('browser_debugger', { op: 'status', space: 's1' })).isError)
})

test('页面跳转清掉旧脚本和行断点，调试器脱离后不复用缓存，不断开已有 UA 调试器', async t => {
  const { tool, emit, debug, call, spaces } = await debugFixture(t)
  debug.attach()
  await tool('source', 'list')
  await tool('debugger', 'set', { scriptId: '7', line: 2 })
  emit('Runtime.executionContextsCleared', {})
  assert.equal((await tool('source', 'list')).total, 0)
  assert.deepEqual((await tool('debugger', 'status')).breakpoints, [])
  assert.ok((await call('browser_source', { space: 's1', op: 'read', scriptId: '7' })).isError)
  await tool('network', 'start')
  emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'old' }] })
  debug.detach()
  assert.equal(debug.listenerCount('message'), 0)
  debug.attach()
  assert.equal((await tool('network', 'console')).total, 0)
  spaces.disconnect('test')
  assert.equal(debug.isAttached(), true)
  assert.equal(debug.listenerCount('message'), 0)
})

test('网页脚本仅保存通过校验的版本，复用 recording，参数按数据传入并限制同源', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sessionbox-js-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { wc, call, spaces } = await fixture(t, false, dir)
  await call('browser_space', create)
  let count = 0
  wc.executeJavaScript = async code => {
    count++
    return new Function('location', 'return ' + code)(new URL(wc.getURL()))
  }
  const script = (op, options = {}) => call('browser_script', { space: 's1', op, ...options })
  const ok = async (op, options) => {
    const res = await script(op, options)
    assert.ok(!res.isError, res.content[0].text)
    return JSON.parse(res.content[0].text)
  }
  const code = 'return await Promise.resolve({value:params.q, n:params.n+1})'
  const verify = 'result.n === 3'
  const q = 'secret"); throw Error("bad")//'
  assert.equal((await ok('execute', { code, verify, params: { q, n: 2 } })).verified, true)
  const { id } = await ok('save', { title: '查询' })
  assert.equal(count, 1)
  assert.equal((await ok('save', { title: '查询' })).id, id)
  const path = join(dir, 'action-presets', id + '.json')
  const raw = await readFile(path, 'utf8')
  assert.doesNotMatch(raw, /secret|hidden|token=/)
  const item = JSON.parse(raw)
  assert.equal(item.kind, 'web-script')
  assert.equal((await ok('list')).items[0].id, id)
  assert.equal((await ok('get', { id })).code, code)
  assert.deepEqual((await ok('run', { id, params: { q: 'again', n: 2 } })).result, { value: 'again', n: 3 })
  assert.ok((await script('run', { id, params: { n: 2 } })).isError)
  assert.ok((await script('get', { id: '../test' })).isError)
  assert.equal((await ok('execute', { code, verify, params: { q, n: 4 } })).verified, false)
  assert.ok((await script('save', { title: '失败版本' })).isError)
  wc.getURL = () => 'https://other.test/'
  assert.ok((await script('run', { id, params: { q, n: 2 } })).isError)
  assert.equal((await ok('list')).items.length, 0)
  wc.getURL = () => 'https://example.test/'
  await writeFile(path, JSON.stringify({ ...item, enabled: false }))
  assert.ok((await script('run', { id, params: { q, n: 2 } })).isError)
  spaces.control('workspace', 'takeover')
  assert.ok((await script('execute', { code })).isError)
  assert.equal(count, 3)
})

test('格式化脚本可搜索并映射断点，事件监听器和异步请求关联源码', async t => {
  const { tool, emit, commands, debug } = await debugFixture(t)
  const raw = 'function go(){const s="a;b";submit(s);}'
  const send = debug.sendCommand.bind(debug)
  debug.sendCommand = async (name, params) => {
    if (name === 'Debugger.getScriptSource') return { scriptSource: raw }
    if (name === 'DOM.getDocument') return { root: { nodeId: 1 } }
    if (name === 'DOM.querySelector') return { nodeId: 2 }
    if (name === 'DOM.resolveNode') return { object: { objectId: 'node' } }
    if (name === 'DOMDebugger.getEventListeners') return { listeners: [{ type: 'click', scriptId: '7', lineNumber: 0, columnNumber: 9 }] }
    return send(name, params)
  }
  await tool('network', 'start')
  const scriptId = '7'
  const list = await tool('debugger', 'listeners', { selector: '#go' })
  assert.equal(list.items[0].type, 'click')
  assert.equal(list.items[0].column, 10)
  assert.ok(commands.some(([name]) => name === 'Runtime.releaseObjectGroup'))
  const columnNumber = raw.indexOf('submit')
  const frame = { scriptId, lineNumber: 0, columnNumber, functionName: 'go', url: 'https://example.test/app.js' }
  emit('Network.requestWillBeSent', { requestId: '3', request: { url: 'https://example.test/find' },
    initiator: { stack: { callFrames: [frame], parent: { description: 'timer', callFrames: [frame] } } } })
  const detail = await tool('network', 'detail', { requestId: '3' })
  assert.equal(detail.initiator[1].name, 'go')
  const located = await tool('source', 'read', { requestId: '3', formatted: true })
  const hit = (await tool('source', 'search', { scriptId, formatted: true, query: 'submit' })).items[0]
  assert.equal(located.line, hit.line)
  assert.match(located.source, /submit/)
  assert.ok(hit.line > 1)
  assert.match((await tool('source', 'read', { scriptId, formatted: true })).source, /"a;b"/)
  await tool('debugger', 'set', { scriptId, formatted: true, line: hit.line, column: hit.column })
  assert.deepEqual(commands.at(-1)[1].location, { scriptId, lineNumber: 0, columnNumber })
  emit('Debugger.paused', { callFrames: [{ location: frame, scopeChain: [] }], asyncStackTrace: { callFrames: [frame] } })
  const state = await tool('debugger', 'status')
  assert.equal(state.frames[0].formatted.line, hit.line)
  assert.equal(state.asyncFrames[0].name, 'go')
})

test('DOM 对比仅在同一站点和控制周期内有效，未给校验条件时明确返回未校验', async t => {
  const { wc, call, spaces } = await fixture(t)
  await call('browser_space', create)
  const script = (op, options = {}) => call('browser_script', { space: 's1', op, ...options })
  wc.executeJavaScript = code => new Function('location', 'return ' + code)(new URL(wc.getURL()))
  const result = JSON.parse((await script('execute', { code: 'return 0' })).content[0].text)
  assert.equal(result.result, 0)
  assert.equal(result.success, true)
  assert.equal(result.verified, null)
  wc.executeJavaScriptInIsolatedWorld = async () => ['p old', 'button']
  await script('snapshot')
  wc.executeJavaScriptInIsolatedWorld = async () => ['p new', 'button', 'button']
  assert.deepEqual(JSON.parse((await script('diff')).content[0].text).changes,
    [{ element: 'p old', delta: -1 }, { element: 'button', delta: 1 }, { element: 'p new', delta: 1 }])
  wc.getURL = () => 'https://elsewhere.test'
  assert.ok((await script('diff')).isError)
  spaces.control('workspace', 'takeover')
  spaces.control('workspace', 'resume')
  wc.getURL = () => 'https://example.test'
  assert.ok((await script('diff')).isError)
})
