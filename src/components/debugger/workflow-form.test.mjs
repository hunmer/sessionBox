import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as vue from 'vue'
import { parse } from 'vue/compiler-sfc'

function form(fields, steps, site = 'https://media.test') {
  const tabs = [
    { tabId: 'other', webContentsId: 1, url: site + '.other.test/' },
    { tabId: 'port', webContentsId: 2, url: site + ':8443/' },
    { tabId: 'home', webContentsId: 3, url: site + '/' },
    { tabId: 'active', webContentsId: 4, url: site + '/home' },
  ]
  const calls = [], replies = []
  const api = {
    getTabs: async () => tabs,
    onWorkflowProgress: () => () => {},
    runWorkflow: async (...args) => { calls.push(args); return replies.shift() ?? { success: true, message: '已完成' } },
  }
  const deps = {
    vue, 'vue-sonner': { toast: { success() {}, error() {} } },
    '@/stores/tab': { useTabStore: () => ({ activeTabId: 'active' }) },
    '@/stores/container': { useContainerStore: () => ({ getContainer: () => undefined }) },
  }
  const file = readFileSync(new URL('./WebWorkflowForm.vue', import.meta.url), 'utf8')
  const source = parse(file).descriptor.scriptSetup.content
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const run = new Function('exports', 'require', 'window', 'defineProps',
    outputText + '\nreturn { eligible, targetId, selectFile, values, preview, stopIndex, submit, form, get label(){ return primaryLabel.value }, discard(){ discardCheckpoint() } }')
  const workflow = { id: 'flow', fields, steps, initialUrl: site + '/start' }
  const ui = run({}, id => deps[id] ?? {}, { api: { debugger: api } }, () => ({ tabs, workflow }))
  return { ui, calls, tabs, replies }
}

test('失败续跑沿用原文件、目标、核对状态和新断点，等待结果时不重发流程', async () => {
  const { ui, calls, replies } = form([{ key: 'file', type: 'file', label: '附件', required: true }],
    [{ type: 'file' }, { type: 'click' }, { type: 'click' }])
  replies.push(
    { success: false, message: '控件被遮挡', resume: { token: 'step', step: 2, phase: 'step' } },
    { success: false, message: '仍在上传', resume: { token: 'result', step: 3, phase: 'result' } }
  )
  const file = new globalThis.File(['payload'], '附件.txt')
  ui.selectFile('file', { target: { files: [file] } })
  ui.preview.value = false
  await ui.submit()
  assert.equal(ui.label, '从第 2 步继续')
  assert.deepEqual(ui.eligible.value.map(t => t.tabId), ['active'])
  ui.selectFile('file', { target: { files: [new globalThis.File([], '其他.txt')] } })
  assert.equal(ui.values.value.file, file)
  await Promise.all([ui.submit(), ui.submit()])
  assert.equal(ui.label, '继续等待结果')
  assert.equal(ui.values.value.file, file)
  await ui.submit()
  const initial = [4, 'flow', { file }, false]
  assert.deepEqual(calls, [initial, [...initial, 'step'], [...initial, 'result']])
  assert.equal(ui.label, '执行至核对处')
  assert.equal(ui.values.value.file, undefined)
})

test('已尝试完整执行却未收到断点时，恢复核对模式', async () => {
  const { ui, replies } = form([], [{ type: 'click' }])
  replies.push({ success: false, message: '执行结果无法确认' })
  ui.preview.value = false
  await ui.submit()
  assert.equal(ui.label, '执行至核对处')
})

test('放弃断点只解锁表单，保留输入并恢复提交前核对', async () => {
  const { ui, calls, replies } = form([{ key: 'text', type: 'text' }], [{ type: 'click' }])
  replies.push({ success: false, message: '等待超时', resume: { token: 'wait', step: 1, phase: 'result' } })
  ui.values.value.text = '内容'
  ui.preview.value = false
  await ui.submit()
  ui.discard()
  assert.equal(calls.length, 1)
  assert.equal(ui.label, '执行至核对处')
  assert.equal(ui.values.value.text, '内容')
  await ui.submit()
  assert.deepEqual(calls[1], [4, 'flow', { text: '内容' }, true])
})

test('断点失效或目标页已替换时不从头执行', async () => {
  for (const changed of [false, true]) {
    const { ui, calls, replies, tabs } = form([], [{ type: 'click' }])
    replies.push({ success: false, message: '未找到', resume: { token: 'abc', step: 1, phase: 'step' } },
      { success: false, message: '断点已失效' })
    await ui.submit()
    if (changed) tabs[3] = { ...tabs[3], webContentsId: 5 }
    await ui.submit()
    assert.equal(ui.label, '执行至核对处')
    assert.equal(calls.length, changed ? 1 : 2)
    if (!changed) assert.equal(calls[1][4], 'abc')
  }
})

test('上传流程只匹配相同来源，默认在最后一次点击前停止，连点执行一次', async () => {
  const { ui, calls } = form([
    { key: 'file', type: 'file', label: '附件', required: true },
    { key: 'title', type: 'text', label: '标题', required: true },
    { key: 'date', type: 'datetime-local', label: '时间' },
  ], [{ type: 'click' }, { type: 'file' }, { type: 'fill' }, { type: 'click' }, { type: 'wait' }])
  assert.deepEqual(ui.eligible.value.map(tab => tab.tabId), ['home', 'active'])
  assert.equal(ui.targetId.value, 'active')
  assert.equal(ui.stopIndex.value, 3)
  await ui.submit()
  assert.equal(calls.length, 0)
  const video = new globalThis.File(['video'], '测试片段.mp4')
  ui.selectFile('file', { target: { files: [video] } })
  assert.equal(ui.values.value.title, '测试片段')
  ui.values.value.date = '2030-01-01T12:00'
  await Promise.all([ui.submit(), ui.submit()])
  assert.deepEqual(calls, [[4, 'flow', { file: video, title: '测试片段', date: '2030-01-01T12:00' }, true]])
  assert.equal(ui.values.value.file, undefined)
})

test('未通过表单日期校验、目标标签或容器发生变化时均不能执行', async () => {
  const { ui, calls, tabs } = form([{ key: 'date', type: 'datetime-local', required: true }], [{ type: 'fill' }])
  ui.values.value.date = '错误时间'
  ui.form.value = { reportValidity: () => false }
  await ui.submit()
  ui.form.value = { reportValidity: () => true }
  ui.values.value.date = '2030-01-01T12:00'
  const original = tabs[3]
  tabs[3] = { ...original, partition: 'other' }
  await ui.submit()
  tabs[3] = { ...original, url: 'https://example.org' }
  await ui.submit()
  assert.deepEqual(calls, [])
})

test('其他站点按字段收集输入、下拉和勾选值，Enter 预览与用户选择完整执行均生效', async () => {
  const { ui, calls } = form([
    { key: 'keyword', type: 'textarea', required: true },
    { key: 'level', type: 'select', required: true, options: [{ label: '普通', value: 'normal' }] },
    { key: 'copy', type: 'checkbox' }
  ], [{ type: 'fill' }, { type: 'press', key: 'Enter' }], 'https://support.test')
  assert.equal(ui.stopIndex.value, 1)
  assert.equal(ui.preview.value, true)
  ui.preview.value = false
  ui.values.value.keyword = '素材与分镜'
  ui.values.value.level = 'normal'
  ui.values.value.copy = true
  await ui.submit()
  assert.deepEqual(calls, [[4, 'flow', { keyword: '素材与分镜', level: 'normal', copy: true }, false]])
  assert.equal(ui.preview.value, true)
})

test('无表单字段或最后提交动作的流程可直接运行', async () => {
  const { ui, calls } = form([], [{ type: 'scroll' }], 'http://localhost')
  assert.equal(ui.stopIndex.value, -1)
  assert.equal(ui.preview.value, false)
  await ui.submit()
  assert.deepEqual(calls, [[4, 'flow', {}, false]])
})
