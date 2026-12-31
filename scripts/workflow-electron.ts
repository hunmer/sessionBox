/** pnpm exec electron "scripts/workflow-electron.ts"
 * Electron + 真实 MCP 录制、磁盘预设、表单回放。仅使用临时用户目录和本机模拟页。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { WorkflowPreset } from '../shared/workflow'
import type { WorkflowCheckpoint } from '../electron/services/workflow'

const require = createRequire(import.meta.url)
const { app, BrowserWindow, screen, session } = require('electron') as typeof import('electron')
const profile = mkdtempSync(join(app.getPath('temp'), 'sessionbox-workflow-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.dock?.hide()

// 离线脚本直接加载应用的 TS 模块，沿用打包器允许省略 .ts 的路径规则。
const ts = require('typescript') as typeof import('typescript')
registerHooks({
  resolve(specifier, ctx, resolve) {
    return resolve(/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier) ? specifier + '.ts' : specifier, ctx)
  },
  load(url, context, load) {
    if (!url.endsWith('.ts')) return load(url, context)
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    })
    return { format: 'commonjs', source: outputText, shortCircuit: true }
  }
})

const files = 'https://files.test'
const library = 'https://library.test'
const layout = `<!doctype html><meta charset="utf-8">
<button onclick="log.background++">切换布局</button>
<dialog style="width:320px;height:180px;overflow:clip">
  <button id="tab"><span style="pointer-events:none">切换布局</span></button>
  <button style="position:absolute;left:150vw" onclick="log.clipped++">切换布局</button>
  <button onclick="log.confirmed++">确认布局</button>
  <button onclick="log.submits++">提交修改</button>
  <button id="moving" onmouseenter="this.style.transform='translateY(15px)'" onclick="log.stable++">校对</button>
  <button style="pointer-events:none" onclick="log.blocked++">不可点</button>
  <div hidden style="position:absolute;inset:0;background:white" onclick="log.blocked++"></div>
</dialog>
<script>
window.log = {background:0, clipped:0, switches:0, blocked:0, confirmed:0, stable:0, submits:0}
document.querySelector('dialog').showModal()
document.querySelector('#tab').onclick = () => {
  log.switches++
  const overlay = document.querySelector('dialog div')
  overlay.hidden = false
  setTimeout(() => { overlay.hidden = true }, 650)
}
</script>`
const upload = `<!doctype html><meta charset="utf-8">
<style>button,input,textarea,select{margin:8px;padding:6px}</style>
<input id="attachment" hidden type="file" accept=".txt" aria-label="附件">
<dialog id="notice">文件预览<button onclick="this.parentElement.close()">继续</button></dialog>
<input id="subject" placeholder="标题">
<textarea aria-label="简介"></textarea>
<select id="mode" aria-label="投递方式"><option value="now">即刻</option><option value="later">预约</option></select>
<input id="date" type="datetime-local" aria-label="预约时间">
<input id="copy" type="checkbox" aria-label="存档">
<button id="send">确认投递</button>
<script>
window.log = {uploads:0, submits:0}
const byId = id => document.getElementById(id)
byId('attachment').onchange = e => {
  log.uploads++
  log.file = e.target.files[0].name
  byId('notice').showModal()
}
byId('date').onkeydown = e => {
  if (e.key === 'Tab' && sessionStorage.fault === 'date') {
    log.changed = 'date'
    e.target.value = ''
  }
}
byId('send').onmouseenter = () => {
  if (sessionStorage.fault === 'mode' && byId('mode').value === 'later') {
    log.changed = 'mode'
    byId('mode').value = 'now'
  }
}
byId('send').onclick = event => {
  log.submits++
  log.trusted = event.isTrusted
  log.title = byId('subject').value
  log.description = document.querySelector('textarea').value
  log.mode = byId('mode').value
  log.scheduledAt = byId('date').value
  log.archived = byId('copy').checked
}
</script>`
const search = `<!doctype html><meta charset="utf-8">
<form><input type="password" placeholder="文档口令"><input placeholder="查询词" type="search"><button>搜索</button></form>
<script>
window.log = {submits:0}
document.querySelector('form').onsubmit = event => {
  event.preventDefault()
  log.submits++
  log.query = document.querySelector('input[type=search]').value
  log.unlocked = document.querySelector('input[type=password]').value === '回放测试口令'
}
</script>`

async function test() {
  const { registerBrowserTools } = require('../electron/services/mcp/tools/browser.ts')
  const isolated = session.fromPartition('workflow-offline')
  for (const scheme of ['https', 'http']) {
    isolated.protocol.handle(scheme, request => {
      const { origin, pathname } = new URL(request.url)
      const html = pathname === '/start' ? '<p>起始页</p>' : pathname === '/layout' ? layout : origin === files ? upload : search
      return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } })
    })
  }
  const win = new BrowserWindow({
    show: false, width: 1280, height: 850, webPreferences: { session: isolated, backgroundThrottling: false }
  })
  const wc = win.webContents
  const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor
  const server = new McpServer({ name: 'offline', version: '1' })
  const client = new Client({ name: 'workflow', version: '1' })
  const tabId = 'tab'
  const context = {
    sessionId: 'test', mainWindow: win,
    store: { listTabs: () => [{ id: tabId }], listWorkspaces: () => [{ id: '__default__' }] },
    webviewManager: {
      getWebContents: () => wc, setAgentActive() {},
      agentPage: async (_id: string, _signal: AbortSignal, url?: string) => {
        if (url) await wc.loadURL(url)
        return wc
      }
    }
  }
  registerBrowserTools(server, context)
  const [local, remote] = InMemoryTransport.createLinkedPair()
  await server.connect(local)
  await client.connect(remote)
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args })
    const message = (result.content as Array<{ text: string }>)[0].text
    assert.ok(!result.isError, message)
    return message
  }

  async function record(url: string, title: string, actions: string[][]) {
    await wc.loadURL(url)
    const { space } = JSON.parse(await call('browser_space', { op: 'attach', tabId, humanize: false }))
    let view = await call('browser_page', { space })
    for (const [op, label, text] of actions) {
      const ref = view.split('\n').find(line => line.startsWith('@') && line.includes(label))?.split(' ')[0]
      if (op !== 'press') assert.ok(ref, '快照未找到 ' + label + '\n' + view)
      const action = op === 'press' ? { op, key: label } : { op, ref, text }
      view = await call('browser_page', { space, actions: [action] })
    }
    const { id } = JSON.parse(await call('browser_space', { op: 'save_preset', space, title }))
    await call('browser_space', { op: 'finish', space })
    const raw = readFileSync(join(profile, 'action-presets', id + '.json'), 'utf8')
    const preset = JSON.parse(raw) as WorkflowPreset
    assert.equal(preset.kind, 'web-workflow')
    assert.equal(preset.name, title)
    assert.ok(!raw.includes(profile))
    assert.doesNotMatch(raw, /原始标题|原始简介|机密查询词|录制附件\.txt|2099-01-02|record-token|录制测试口令|@\w+\.\w+/)
    return preset
  }

  const first = join(profile, '录制附件.txt')
  const second = join(profile, '回放附件.txt')
  writeFileSync(first, 'first')
  writeFileSync(second, 'second')
  const read = () => wc.executeJavaScript('window.log')
  const catalogue = await record(library + '/find?token=record-token', '检索文档', [
    ['fill', '文档口令', '录制测试口令'], ['fill', '查询词', '机密查询词'], ['press', 'Enter']
  ])
  assert.deepEqual(await read(), { submits: 1, query: '机密查询词', unlocked: false })
  assert.equal(catalogue.fields.length, 2)
  assert.ok(catalogue.fields.some(field => field.type === 'password'))

  const form = await record(files + '/upload', '文件投递', [
    ['file', '附件', first], ['click', '继续'], ['fill', '标题', '原始标题'], ['fill', '简介', '原始简介'],
    ['select', '投递方式', 'later'], ['fill', '预约时间', '2099-01-02T11:30'], ['press', 'Tab'],
    ['check', '存档', 'true'], ['click', '确认投递']
  ])
  assert.deepEqual(await read(), {
    uploads: 1, submits: 1, trusted: true, file: '录制附件.txt', title: '原始标题',
    description: '原始简介', mode: 'later', scheduledAt: '2099-01-02T11:30', archived: true
  })
  assert.equal(form.fields.length, 6)
  console.log('两个站点通过 MCP 录制并保存，文件和输入值未落盘')

  const { agentSpaces } = require('../electron/services/mcp/spaces.ts')
  const { clearPointer } = require('../electron/services/mcp/page-actions.ts')
  const { runWorkflow } = require('../electron/services/workflow.ts') as typeof import('../electron/services/workflow')
  async function run(preset: WorkflowPreset, values: Record<string, string | boolean>, preview = false,
    recovery: { resume?: WorkflowCheckpoint; checkpoint?: (point: WorkflowCheckpoint) => void; progress?: (message: string) => void } = {}) {
    const task = agentSpaces.attach(context, tabId, false, () => clearPointer(wc))
    try {
      return await agentSpaces.run(task, (check: () => void) => runWorkflow(wc, preset, values, preview,
        { scale, check, progress: () => {}, ...recovery }))
    } finally {
      agentSpaces.disconnect(context.sessionId)
    }
  }
  // 可见的同名未选项和隐藏模板里的选中项都不能充当用户选择。
  await wc.loadURL(form.initialUrl)
  await wc.executeJavaScript(`
    document.body.insertAdjacentHTML('beforeend', [
      '<label><input type="radio" checked><span>普&#8203;通投递</span><small>预计两天送达</small></label>',
      '<div role="radiogroup"><div role="radio" aria-checked="true">站内通知</div></div>',
      '<input type="checkbox" aria-label="保 留 副 本" checked>',
      '<label style="display:none"><input type="radio" checked>预约投递</label>',
      '<label><input id="appointment" type="radio" name="schedule">预约投递</label>',
      '<label><input type="radio" name="schedule" checked>立即投递</label>'
    ].join(''))
  `)
  const checkedDelivery: WorkflowPreset = {
    ...form, fields: [], steps: [form.steps.at(-1)!],
    checks: ['普通投递', '站内通知', '保留副本', '预约投递'].map(checked => ({ checked }))
  }
  let conditionPoint: WorkflowCheckpoint | undefined
  await assert.rejects(run(checkedDelivery, {}, false, {
    checkpoint: point => { conditionPoint = point }
  }), /预约投递/)
  assert.equal(conditionPoint?.phase, 'step')
  assert.equal((await read()).submits, 0)
  await wc.executeJavaScript('byId("appointment").checked = true')
  await run(checkedDelivery, {}, false, { resume: conditionPoint })
  assert.equal((await read()).submits, 1)
  console.log('原生与 ARIA 选项、隐藏同名项拦截、修正后断点单次提交通过')

  const reminder = '点击发布后，如作品还在上传中，请勿关闭页面，等待上传发布完成'
  const delivery: WorkflowPreset = {
    ...form, fields: form.fields.slice(0, 2),
    steps: [...form.steps.slice(0, 3),
      { id: 'review', type: 'click', url: form.initialUrl, locator: { css: '#review' } },
      form.steps.at(-1)!],
    completion: { pending: [reminder], success: ['投递成功'], failure: ['投递失败'], timeoutMs: 1000 }
  }
  const dispatch = { ...delivery, fields: [], steps: [delivery.steps.at(-1)!] }
  await wc.loadURL(form.initialUrl)
  await wc.executeJavaScript(`
    document.body.insertAdjacentHTML('beforeend', '<p>${reminder}</p><output id="result"></output>')
    byId('send').addEventListener('click', () => {
      setTimeout(() => { byId('result').textContent = '投递成功' }, 650)
    })
  `)
  await run({ ...dispatch, completion: { ...dispatch.completion, timeoutMs: 3500 } }, {})
  assert.equal(await wc.executeJavaScript('byId("result").textContent'), '投递成功', '必须等到明确成功，常驻上传提示不能代表完成')
  assert.equal((await read()).submits, 1)

  // 不配置站点规则时也识别常见发布按钮，上传未完成不按下，结果明确失败时不自动重试。
  const publish = { ...dispatch, completion: undefined, steps: [
    { ...dispatch.steps[0], locator: { tag: 'button', text: '发布' } }
  ] }
  await wc.loadURL(form.initialUrl)
  await wc.executeJavaScript(`
    byId('send').textContent = '发布'
    document.body.insertAdjacentHTML('beforeend','<p>${reminder}</p><p id="uploading">视频上传中 47%</p>')
    byId('send').addEventListener('click', () => {
      log.early = !log.uploadFinished
      byId('uploading').textContent = '发布失败'
    })
    setTimeout(() => { log.uploadFinished = true; byId('uploading').textContent = '上传完成' }, 900)
  `)
  const messages: string[] = []
  await assert.rejects(run(publish, {}, false, { progress: message => messages.push(message) }), /上传或提交失败/)
  assert.ok(messages.some(message => message.includes('仍在上传')))
  assert.equal((await read()).early, false)
  assert.equal((await read()).submits, 1)
  await wc.loadURL(form.initialUrl)
  await assert.rejects(run(dispatch, {}, false, { progress(message) {
    if (message.includes('等待网站确认')) agentSpaces.control('__default__', 'takeover')
  } }), /User took control/)
  assert.equal((await read()).submits, 1)
  console.log('上传前置等待、发布失败、等待时接手不重复点击均通过')

  await wc.loadURL(form.initialUrl)
  await wc.executeJavaScript(`
    document.body.insertAdjacentHTML('beforeend', '<p>${reminder}</p><output id="result"></output>' +
      '<button id="review" style="pointer-events:none">校对投递</button>')
    log.reviews = log.edits = 0
    byId('review').onclick = () => log.reviews++
    byId('subject').oninput = () => log.edits++
    void 0
  `)
  const entry = { [delivery.fields[0].key]: second, [delivery.fields[1].key]: '断点后校验' }
  let saved: WorkflowCheckpoint | undefined
  const resumeDelivery = () => run(delivery, entry, false, {
    resume: saved, checkpoint: point => { saved = point }
  })
  await assert.rejects(resumeDelivery(), /遮挡/)
  assert.equal(saved?.index, 3)
  assert.equal(saved?.phase, 'step')
  const firstCheckpoint = saved
  assert.equal((await read()).uploads, 1)
  await wc.executeJavaScript('byId("review").style.pointerEvents = "auto"; byId("subject").value = "网页改写"')
  // 每次退出 run 都会清空临时引用，续跑时必须重新定位已完成的输入框。
  await assert.rejects(resumeDelivery(), /变化|不一致/)
  assert.equal((await read()).submits, 0)
  await wc.executeJavaScript('byId("subject").value = "断点后校验"')
  await assert.rejects(resumeDelivery(), /超时|未确认|未能确认/)
  assert.equal(saved?.index, 4)
  assert.equal(saved?.phase, 'result')
  assert.equal((await read()).submits, 1)
  await wc.executeJavaScript('byId("result").textContent = "投递成功"')
  await resumeDelivery()
  const deliveryLog = await read()
  assert.deepEqual([deliveryLog.uploads, deliveryLog.edits, deliveryLog.reviews, deliveryLog.submits], [1, 1, 1, 1])
  console.log('断点重定位、改写拦截、等待成功、超时后仅继续等待，上传和提交均一次')
  await wc.loadURL(form.initialUrl)
  await assert.rejects(run(delivery, entry, false, { resume: firstCheckpoint }), /断点已失效/)
  assert.equal((await read()).uploads, 0)

  const url = library + '/layout'
  await wc.loadURL(url)
  await run({
    id: 'layout', kind: 'web-workflow', name: '调整布局', initialUrl: url, fields: [],
    steps: [
      { id: '1', url, type: 'click', locator: { text: '切换布局', index: -1 } },
      { id: '2', url, type: 'click', locator: { text: '确认布局' } },
      { id: '3', url, type: 'click', locator: { text: '校对' } },
      { id: '4', url, type: 'click', locator: { text: '提交修改' } }
    ]
  }, {}, true)
  await assert.rejects(run({
    id: 'blocked', kind: 'web-workflow', name: '阻止误点', initialUrl: url, fields: [],
    steps: [{ id: '1', url, type: 'click', locator: { text: '不可点' } }]
  }, {}), /第 1.*不可点.*遮挡/)
  assert.deepEqual(await read(), { background: 0, clipped: 0, switches: 1, blocked: 0, confirmed: 1, stable: 1, submits: 0 })
  console.log('弹窗同名控件裁切、短暂遮挡及核对前单次点击通过')

  const values = Object.fromEntries(catalogue.fields.map(field =>
    [field.key, field.type === 'password' ? '回放测试口令' : '新的检索词']))
  await wc.loadURL(library + '/start')
  await run(catalogue, values, true)
  assert.equal((await read()).submits, 0)
  await wc.loadURL(library + '/start')
  await run(catalogue, values)
  assert.deepEqual(await read(), { submits: 1, query: '新的检索词', unlocked: true })

  const schedule = '2099-04-06T18:50'
  const replacements: Record<string, string | boolean> = {
    file: second, text: '新标题', textarea: '新简介', select: 'later', checkbox: false, 'datetime-local': schedule
  }
  const data = Object.fromEntries(form.fields.map(field => [field.key, replacements[field.type]]))
  const start = () => wc.loadURL(files + '/start')
  await wc.loadURL(files + '.invalid/start')
  await assert.rejects(run(form, data))
  assert.equal(wc.getURL(), files + '.invalid/start')

  await start()
  wc.once('did-finish-load', () => agentSpaces.control('__default__', 'takeover'))
  await assert.rejects(run(form, data), /User took control/)
  assert.equal((await read()).submits, 0)

  await start()
  await run(form, data, true)
  assert.equal((await read()).uploads, 1)
  assert.equal((await read()).submits, 0)
  assert.equal(await wc.executeJavaScript('document.getElementById("subject").value'), '新标题')
  for (const fault of ['date', 'mode']) {
    await start()
    await wc.executeJavaScript(`sessionStorage.fault = '${fault}'`)
    await assert.rejects(run(form, data))
    const log = await read()
    assert.equal(log.changed, fault)
    assert.equal(log.submits, 0)
    await wc.executeJavaScript('sessionStorage.removeItem("fault")')
    console.log('已拦截网页改写', fault)
  }
  for (const mode of ['now', 'later']) {
    await start()
    await run(form, { ...data, [form.fields.find(field => field.type === 'select')!.key]: mode })
    assert.deepEqual(await read(), {
      uploads: 1, submits: 1, trusted: true, file: '回放附件.txt', title: '新标题',
      description: '新简介', mode, scheduledAt: schedule, archived: false
    })
  }
  // 表单中的条件步骤只在相符时执行，页面未达到预期状态时不得提交。
  const conditional = structuredClone(form)
  const mode = conditional.fields.find(field => field.type === 'select')!.key
  const date = conditional.fields.find(field => field.type === 'datetime-local')!.key
  conditional.steps.find(step => step.field === date)!.when = { field: mode, equals: 'later' }
  conditional.checks = [{ checked: '不存在的选项', when: { field: mode, equals: 'later' } }]
  await start()
  await assert.rejects(run(conditional, data), /提交条件/)
  assert.equal((await read()).submits, 0)
  await start()
  await run(conditional, { ...data, [mode]: 'now' })
  assert.equal((await read()).scheduledAt, '')
  assert.equal((await read()).submits, 1)
  await client.close()
  await server.close()
  win.destroy()
  console.log('跨域拒绝、接管中断、弹窗、仅填表、Enter 和点击单次提交均通过')
}

const timer = setTimeout(() => { console.error('离线验证超时'); app.exit(1) }, 90_000)
app.on('quit', () => rmSync(profile, { recursive: true, force: true }))
app.whenReady().then(test).then(() => { clearTimeout(timer); app.exit(0) }).catch(error => {
  console.error(error)
  app.exit(1)
})
