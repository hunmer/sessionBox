import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { load } from '../../../scripts/contracts/load.mjs'

function fixture() {
  const bus = new EventEmitter()
  const { agentSpaces: spaces } = load('electron/services/mcp/spaces.ts', {
    '../plugin-event-bus': { pluginEventBus: bus }
  })
  const tabs = [], workspaces = [], events = [], active = new Set(), controls = new Map()
  const ctx = {
    sessionId: 'one',
    store: {
      createAgentWorkspace: title => {
        const workspace = { id: 'w' + workspaces.length, title, source: 'agent' }
        workspaces.push(workspace)
        return workspace
      },
      listTabs: () => tabs,
      createTab: data => {
        const tab = { ...data, id: 't' + tabs.length }
        tabs.push(tab)
        return tab
      },
      getContainerById: id => ({ type: id === 'chrome' ? 'chrome' : 'sessionbox' })
    },
    mainWindow: { isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } },
    webviewManager: {
      registerPendingView() {},
      ensureWebContentsForTab() {},
      setAgentActive(id, value, onControl) {
        if (value) active.add(id)
        else active.delete(id)
        if (onControl) controls.set(id, onControl)
        else controls.delete(id)
      }
    }
  }
  const create = (title = '工作区', sessionId = 'one', extra = {}) =>
    spaces.create({ ...ctx, sessionId }, { title, url: 'https://example.test', ...extra }, () => {})
  return { spaces, tabs, workspaces, events, active, create, bus, controls }
}

test('页内按钮只交接对应任务，取消后保留页面并卸载按钮', () => {
  const { spaces, create, controls, active, tabs } = fixture()
  const first = create()
  create('另一个任务')
  controls.get('t0')('takeover')
  assert.deepEqual([...active], ['t1'])
  assert.equal(first.state.control, 'user')
  controls.get('t0')('resume')
  assert.equal(first.state.control, 'agent')
  controls.get('t0')('stop')
  assert.equal(tabs.length, 2)
  assert.deepEqual([...controls.keys()], ['t1'])
  assert.deepEqual(spaces.list().map(s => s.tabId), ['t1'])
  spaces.disconnect('one')
  assert.equal(controls.size, 0)
})

test('后台工作区按会话和容器分离，简短引用不能跨连接使用', () => {
  const { spaces, create, tabs, events, active } = fixture()
  const a = create('新闻', 'one', { containerId: 'account' })
  const b = create('日历', 'two')
  assert.notEqual(a.id, b.id)
  assert.equal(tabs[0].workspaceId, 'w0')
  assert.equal(tabs[1].workspaceId, 'w1')
  assert.equal(tabs[0].standaloneContainerId, 'account')
  assert.equal(events[0][0], 'on:mcp:open')
  assert.equal(events[0][1].activate, false)
  assert.equal(JSON.stringify(events).includes('sessionId'), false)
  assert.throws(() => spaces.get('two', a.id))
  assert.deepEqual([...active], ['t0', 't1'])
  spaces.disconnect('one')
  assert.deepEqual([...active], ['t1'])
  assert.deepEqual(spaces.list().map(x => x.title), ['日历'])
  assert.equal(tabs.length, 2)
})

test('接管时拒绝新请求，交还也不恢复旧批次，关闭标签或删除工作区释放控制', async () => {
  const { spaces, create, bus } = fixture()
  const a = create()
  const wait = Promise.withResolvers()
  const actions = []
  const batch = spaces.run(a, async check => {
    actions.push('first')
    await wait.promise
    check()
    actions.push('second')
  })
  await assert.rejects(spaces.run(a, async () => {}), /busy/)
  spaces.control('w0', 'takeover')
  await assert.rejects(spaces.run(a, async () => {}), /user/)
  spaces.control('w0', 'resume')
  wait.resolve()
  await assert.rejects(batch)
  assert.deepEqual(actions, ['first'])
  await spaces.run(a, async check => check())
  bus.emit('tab:closed', { tabId: 't0' })
  assert.throws(() => spaces.get('one', a.id))
  create()
  bus.emit('workspace:deleted', 'w1')
  assert.equal(spaces.list().length, 0)
})

test('交给用户会激活对应页面，旧工具不能绕过接管或停止，停止保留页面', () => {
  const { spaces, create, tabs, events } = fixture()
  const a = create()
  spaces.handoff(a)
  assert.ok(events.find(([channel, value]) => channel === 'on:mcp:open' && value.activate && value.tab.id === 't0'))
  assert.equal(spaces.list()[0].control, 'user')
  assert.throws(() => spaces.assertLegacyAllowed('t0'))
  spaces.control('w0', 'stop')
  assert.throws(() => spaces.assertLegacyAllowed('t0'))
  assert.throws(() => spaces.get('one', a.id))
  assert.doesNotThrow(() => spaces.assertLegacyAllowed('other'))
  assert.equal(tabs.length, 1)
})

test('拒绝非网页协议和外部 Chrome 容器，不留下空工作区', () => {
  const { create, workspaces } = fixture()
  assert.throws(() => create('test', 'one', { url: 'file:///tmp/test' }))
  assert.throws(() => create('test', 'one', { containerId: 'chrome' }))
  assert.equal(workspaces.length, 0)
})
