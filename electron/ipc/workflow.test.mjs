import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { load } from '../../scripts/contracts/load.mjs'

function fixture() {
  const handlers = new Map(), calls = []
  const wc = { id: 17, isDestroyed: () => false, getURL: () => 'https://forms.example.test/home' }
  const win = { isDestroyed: () => false, getBounds: () => ({}), webContents: Object.assign(new EventEmitter(), { mainFrame: {}, send(...args) { this.emit(...args) } }) }
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  const preset = { id:'sample', kind:'web-workflow', name:'流程', initialUrl:'https://forms.example.test/post',
    fields:[{key:'file',type:'file'},{key:'title',type:'text'}], steps:[{id:'1', type:'file', field:'file', url:wc.getURL()}] }
  let text = ''
  const clipboard = { async writeText(value) { text = value }, readText: async () => text }
  const imported = new Map()
  const electron = {
    clipboard,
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
  const deps = {
    electron, 'node:crypto': { randomUUID, createHash }, '../services/store': store, '../services/webview-manager': { webviewManager: manager },
    '../services/mcp/spaces': { agentSpaces }, '../services/workflow': runner,
    'fs/promises': {
      mkdir: async () => {},
      readdir: async () => [{ name: 'sample.json', isFile: () => true }],
      readFile: async () => JSON.stringify(preset),
      writeFile: async (path, raw) => {
        if (path.endsWith('/sample.json')) Object.assign(preset, JSON.parse(raw))
        else imported.set(path, JSON.parse(raw))
      },
    }, path: { join: (...parts) => parts.join('/') },
    '../services/mcp/page-actions': { clearPointer: () => {} }
  }
  const recordingLinks = load('electron/services/recording-links.ts', deps)
  const script = load('electron/services/script-recording.ts', {
    ...deps, './recording-links': recordingLinks, './mcp/spaces': { agentSpaces },
    'node:fs/promises': deps['fs/promises'], 'node:path': deps.path
  })
  load('electron/ipc/debugger.ts', { ...deps, '../services/script-recording': script, '../services/recording-links': recordingLinks }).registerDebuggerIpcHandlers()
  const api = load('preload/namespaces/debugger.ts', { electron }).createDebuggerApi()
  const run = (title = '测试', token) => api.runWorkflow(17, 'sample', { file: { selectedPath: '/tmp/test.mp4' }, title }, false, token)
  return { event, run, calls, agentSpaces, wc, api, preset, clipboard, imported, recordingLinks, electron, win }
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

test('录制分享链接可粘贴导入普通录制和表单，生成新 ID 并保留原件', async () => {
  for (const workflow of [true, false]) {
    const { api, preset, clipboard, imported, win } = fixture()
    if (!workflow) {
      delete preset.kind
      delete preset.fields
      preset.steps = [{ id: '1', type: 'input', payload: { value: '中文 + & %' } }]
    } else {
      preset.fields = preset.fields.map(field => ({ ...field, label: field.key, required: true }))
      preset.completion = { success: ['完成'] }
    }
    preset.partition = 'private-session'
    preset.enabled = false
    assert.equal((await api.shareActionPreset('sample')).success, true)
    const link = await clipboard.readText()
    assert.match(link, /^sessionbox:\/\/json\?data=/)
    assert.ok(!link.includes('private-session'))
    const preview = new Promise(resolve => win.webContents.once('on:recording:preview', resolve))
    const pending = api.importActionPreset()
    const request = await preview
    assert.equal(imported.size, 0)
    assert.equal(request.steps[0].type, preset.steps[0].type)
    assert.ok(!JSON.stringify(request).includes('中文 + & %'))
    await clipboard.writeText('已变更')
    await api.resolveRecordingImport(request.id, true)
    assert.equal((await pending).success, true)
    assert.equal(imported.size, 1)
    const [copy] = imported.values()
    assert.notEqual(copy.id, 'sample')
    assert.equal(preset.id, 'sample')
    for (const key of ['name', 'initialUrl', 'enabled', 'steps', 'kind', 'fields', 'completion']) {
      assert.deepEqual(copy[key], preset[key])
    }
    assert.equal(copy.stepCount, 1)
  }
})

test('粘贴导入拒绝其他协议、无效 JSON 和非法步骤', async () => {
  const { api, clipboard, imported } = fixture()
  const link = payload => 'sessionbox://json?data=' + encodeURIComponent(JSON.stringify(payload))
  for (const text of ['', 'sessionbox://json?data=%7B', link({ action: 'openPage' }),
    link({ action: 'importRecording', preset: { name: '无效', steps: [{ type: 'navigate', url: 'file:///tmp/test' }] } })]) {
    await clipboard.writeText(text)
    assert.equal((await api.importActionPreset()).success, false)
  }
  assert.equal(imported.size, 0)
})

test('分享文件步骤只保留文件名', async () => {
  const { api, preset, clipboard } = fixture()
  delete preset.kind
  preset.steps = [{ id: 'a', type: 'file', payload: { files: ['/Users/test/a.pdf', 'C:\\private\\b.jpg'] } }]
  assert.equal((await api.shareActionPreset('sample')).success, true)
  const data = JSON.parse(new URL(await clipboard.readText()).searchParams.get('data'))
  assert.deepEqual(data.preset.steps[0].payload.files, ['a.pdf', 'b.jpg'])
})

test('协议弹窗显示真实域名和步骤数，取消不写入，重复唤起只确认一次', async () => {
  const { recordingLinks, api, win, imported } = fixture()
  const payload = { preset: { name: '测试录制', initialUrl: 'https://forms.example.test/path?secret=abc',
    stepCount: 99, steps: [{ id: '1', type: 'click' }] } }
  const prompts = [], messages = []
  win.webContents.on('on:recording:preview', data => prompts.push(data))
  win.webContents.on('on:recording:imported', name => messages.push(name))
  const first = recordingLinks.confirmRecordingImport(win, payload)
  const prompt = prompts[0]
  assert.equal(prompt.name, '测试录制')
  assert.equal(prompt.site, 'forms.example.test')
  assert.doesNotMatch(JSON.stringify(prompt), /secret/)
  assert.equal(prompt.steps.length, 1)
  assert.equal(imported.size, 0)
  await api.resolveRecordingImport(prompt.id, false)
  await first
  assert.equal(imported.size, 0)
  const second = recordingLinks.confirmRecordingImport(win, payload)
  await recordingLinks.confirmRecordingImport(win, payload)
  assert.equal(prompts.length, 2)
  await api.resolveRecordingImport(prompts[1].id, true)
  await api.resolveRecordingImport(prompts[1].id, true)
  await second
  assert.equal(imported.size, 1)
  assert.deepEqual(messages, ['测试录制'])
})

test('粘贴导入关闭预览后不写入', async () => {
  const { api, win, imported, clipboard } = fixture()
  await clipboard.writeText('sessionbox://json?data=' + encodeURIComponent(JSON.stringify({
    action: 'importRecording', preset: { name: '测试', steps: [{ type: 'click', locator: { text: '提交' } }] }
  })))
  win.webContents.once('on:recording:preview', request => {
    assert.equal(request.steps[0].target, '提交')
    void api.resolveRecordingImport(request.id, false)
  })
  assert.equal((await api.importActionPreset()).cancelled, true)
  assert.equal(imported.size, 0)
})

test('JS 录制沿用录制列表，主窗口只能按已保存 ID 同源回放，禁止链接导入和直接覆盖代码', async () => {
  const { event, api, preset, wc, agentSpaces, recordingLinks } = fixture()
  const id = randomUUID()
  Object.assign(preset, {
    id, kind: 'web-script', initialUrl: 'https://forms.example.test',
    steps: [{ id: 's1', type: 'script', payload: { keys: ['q'], code: 'return params.q', verify: 'result === 42' } }]
  })
  wc.executeJavaScript = async code => new Function('location', 'return ' + code)(new URL(wc.getURL()))
  assert.throws(() => recordingLinks.portablePreset(preset))
  assert.equal((await api.loadActionPreset(id)).run.kind, 'web-script')
  assert.equal((await api.updateActionPreset(id, { steps: [] })).success, false)
  assert.equal((await api.runScriptRecording('tab', id, { q: 42 })).result, 42)
  assert.equal((await api.runScriptRecording('tab', id, { q: 43 })).success, false)
  assert.equal(agentSpaces.list().length, 0)
  preset.enabled = false
  assert.equal((await api.runScriptRecording('tab', id, { q: 42 })).success, false)
  preset.enabled = true
  event.senderFrame = {}
  assert.equal((await api.runScriptRecording('tab', id, { q: 42 })).success, false)
})
