import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { load } from '../../scripts/contracts/load.mjs'

function fixture() {
  const handlers = new Map(), calls = []
  const wc = { id: 17, isDestroyed: () => false, getURL: () => 'https://forms.example.test/home' }
  const win = { isDestroyed: () => false, getBounds: () => ({}), webContents: { mainFrame: {}, send() {} } }
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  const preset = { id:'sample', kind:'web-workflow', name:'流程', initialUrl:'https://forms.example.test/post',
    fields:[{key:'file',type:'file'},{key:'title',type:'text'}], steps:[{id:'1', type:'file', field:'file', url:wc.getURL()}] }
  const electron = {
    app: { getPath: () => '/tmp' },
    webContents: { fromId: id => id === wc.id ? wc : null },
    screen: { getDisplayMatching: () => ({ scaleFactor: 2 }) },
    webUtils: { getPathForFile: file => file.selectedPath },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(event, ...args) }
  }
  const { agentSpaces } = load('electron/services/mcp/spaces.ts', {
    '../plugin-event-bus': { pluginEventBus: new EventEmitter() }
  })
  const manager = {
    getMainWindow: () => win,
    getWebContents: id => id === 'tab' ? wc : null,
    setAgentActive: (_id, active, cb) => { calls.push(active); manager.control = cb }
  }
  const store = { listTabs: () => [{ id: 'tab', title: '表单' }], listWorkspaces: () => [{ id: '__default__' }] }
  const runner = {
    runWorkflow: async (_wc, preset, data, preview, opts) => {
      opts.check()
      calls.push([data.file, data.title, opts.scale, agentSpaces.list()[0].control])
      if (data.title === '接手') manager.control('takeover')
      if (data.title === '断点') {
        if (!opts.resume) {
          opts.checkpoint({ index: 0, phase: 'step', documentId: 99 })
          throw Error('暂时被遮挡')
        }
        assert.equal(opts.resume.documentId, 99)
      }
      opts.check()
      return '已填写'
    }
  }
  load('electron/ipc/debugger.ts', {
    electron, 'node:crypto': { randomUUID, createHash }, '../services/store': store, '../services/webview-manager': { webviewManager: manager },
    '../services/mcp/spaces': { agentSpaces }, '../services/workflow': runner,
    'fs/promises': {
      mkdir: async () => {},
      readdir: async () => [{ name: 'sample.json', isFile: () => true }],
      readFile: async () => JSON.stringify(preset),
      writeFile: async (_, raw) => Object.assign(preset, JSON.parse(raw)),
    }, path: { join: (...parts) => parts.join('/') },
    '../services/mcp/page-actions': { clearPointer: () => {} }
  }).registerDebuggerIpcHandlers()
  const api = load('preload/namespaces/debugger.ts', { electron }).createDebuggerApi()
  const run = (title = '测试', token) => api.runWorkflow(17, 'sample', { file: { selectedPath: '/tmp/test.mp4' }, title }, false, token)
  return { event, run, calls, agentSpaces, wc, api, preset }
}

test('断点只允许同一页面、原预设和原表单使用一次，不能由渲染端指定任意步骤', async () => {
  const { run, calls, preset, wc } = fixture()
  const { resume } = await run('断点')
  assert.ok(resume?.token)
  assert.deepEqual(resume, { token: resume.token, phase: 'step', step: 1 })
  assert.equal((await run('篡改', resume.token)).success, false)
  assert.equal((await run('断点', '伪造')).success, false)
  const originalUrl = wc.getURL
  wc.getURL = () => originalUrl() + '?record=other'
  assert.equal((await run('断点', resume.token)).success, false)
  wc.getURL = originalUrl
  preset.name = '已被修改'
  assert.equal((await run('断点', resume.token)).success, false)
  preset.name = '流程'
  assert.equal((await run('断点', resume.token)).success, true)
  assert.equal((await run('断点', resume.token)).success, false)
  assert.equal(calls.filter(Array.isArray).length, 2)
})

test('表单从本机选择视频，先接管再运行，成功后释放且不可用通用播放入口重放', async () => {
  const { run, calls, agentSpaces, api } = fixture()
  assert.equal((await api.playActionRun(17, { kind: 'web-workflow', steps: [{ type: 'file' }] })).success, false)
  assert.deepEqual(await run(), { success: true, message: '已填写' })
  assert.deepEqual(calls, [true, ['/tmp/test.mp4', '测试', 2, 'agent'], false])
  assert.deepEqual(agentSpaces.list(), [])
})

test('用户中途接手会停止而不重试，不允许外部框架或非预设站点页面启动', async () => {
  const { run, calls, wc, event, agentSpaces } = fixture()
  assert.equal((await run('接手')).success, false)
  assert.equal(calls.filter(Array.isArray).length, 1)
  assert.deepEqual(agentSpaces.list(), [])
  calls.length = 0
  wc.getURL = () => 'https://forms.example.test.example.org/'
  assert.equal((await run()).success, false)
  wc.getURL = () => 'https://forms.example.test/home'
  event.senderFrame = {}
  assert.equal((await run()).success, false)
  assert.deepEqual(calls, [])
})

test('旧录制执行工具不会将表单预设当作普通点击序列执行', async () => {
  const { executeRecordingTool } = load('electron/services/ai-proxy-tools.ts', {
    electron: { app: { getPath: () => '/tmp' } },
    path: { join: (...parts) => parts.join('/') },
    fs: { mkdirSync() {}, readFileSync: () => '{"kind":"web-workflow","steps":[]}' },
    './webview-manager': { webviewManager: { getWebContents: () => ({}) } },
    './action-player': { playActionRun: () => assert.fail('不应使用旧播放器') }
  })
  const result = await executeRecordingTool('execute_recording', { id: 'sample', tabId: 'tab' })
  assert.match(result.error, /流程表单/)
})

test('旧录制默认启用，禁用后编辑仍保留状态，重新启用后可加载', async () => {
  const { api, run } = fixture()
  const list = async () => (await api.listActionPresets())[0]
  assert.equal((await list()).enabled, true)
  assert.equal((await api.updateActionPreset('sample', { enabled: false })).success, true)
  await api.updateActionPreset('sample', { name: '新名称' })
  assert.equal((await list()).name, '新名称')
  assert.equal((await list()).enabled, false)
  assert.equal((await api.loadActionPreset('sample')).success, false)
  assert.equal((await api.loadActionPreset('sample', true)).success, true)
  assert.equal((await run()).success, false)
  await api.updateActionPreset('sample', { enabled: true })
  assert.equal((await api.loadActionPreset('sample')).success, true)
})
