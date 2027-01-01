import assert from 'node:assert/strict'
import test from 'node:test'
import * as pinia from 'pinia'
import * as vue from 'vue'
import { load } from './load.mjs'

test('跨分组页面按容器共享或隔离分区，未选容器使用默认会话，重放请求保持一致', () => {
  const pages = [
    { id: 'a', groupId: 'g1', containerId: 'shared' },
    { id: 'b', groupId: 'g2', containerId: 'shared' },
    { id: 'c', groupId: 'g1', containerId: 'other' },
    { id: 'd', groupId: 'g1' },
  ]
  const { webviewManager } = load('electron/services/webview-manager.ts', {
    './store': {
      getTabImplementation: () => 'webview',
      getPageById: id => pages.find(page => page.id === id),
    },
    '../utils/user-agent': load('electron/utils/user-agent.ts'),
  })
  const created = []
  webviewManager.setMainWindow({
    isDestroyed: () => false,
    webContents: { send(channel, view) { if (channel === 'on:tab-webview:create') created.push(view) } },
  })
  for (const { id } of pages) webviewManager.createView('tab-' + id, id, 'https://example.test')
  webviewManager.createView('external', '', 'https://example.test', 'other')
  assert.deepEqual(created.map(view => view.partition), [
    'persist:container-shared', 'persist:container-shared', 'persist:container-other', '', 'persist:container-other',
  ])
  assert.deepEqual(webviewManager.getRequestedWebviews(), created)
})

function loadChatDb() {
  class Dexie {
    version(number) {
      return { stores: schema => ({ upgrade: fn => { this[number] = { schema, fn } } }) }
    }
  }
  return load('src/lib/chat-db.ts', { dexie: Dexie })
}

test('聊天库 v3 创建 scope 索引，旧会话补 agent 并保留已有作用域', async () => {
  const { chatDb } = loadChatDb()
  const { schema, fn } = chatDb[3]
  assert.ok(schema.sessions.split(',').map(field => field.trim()).includes('scope'))
  const rows = [{ id: 'legacy' }, { id: 'existing', scope: 'plugin' }]
  const sessions = { toCollection: () => ({ modify: update => rows.forEach(update) }) }
  await fn({ table: name => ({ sessions })[name] })
  assert.deepEqual(rows.map(row => row.scope), ['agent', 'plugin'])
})

test('聊天作用域独立创建和重载会话，并发流结束时互不干扰', async () => {
  pinia.setActivePinia(pinia.createPinia())
  const db = loadChatDb()
  const rows = []
  db.chatDb.sessions = {
    add: row => rows.push(row),
    where: key => ({ equals: value => ({
      reverse: () => ({ sortBy: () => rows.filter(row => row[key] === value) }),
    }) }),
  }
  const streams = new Map()
  const { createChatStore } = load('src/stores/chat.ts', {
    pinia, vue,
    './ai-provider': { useAIProviderStore: () => ({ currentModel: { id: 'm' }, currentProvider: { id: 'p' } }) },
    './chat-ui': { useChatUIStore: () => ({}) },
    '@/lib/chat-db': {
      ...db,
      addMessage: async msg => ({ ...msg, id: msg.sessionId + '-' + msg.role }),
      async updateSessionTitle() {},
      async updateMessage() {},
    },
    '@/lib/agent/agent': {
      async runAgentStream(history, prompt, images, callbacks) { streams.set(prompt, callbacks) },
    },
  }, {
    window: { api: { chat: { async appendMessageLog() {} } } },
  })
  const a = createChatStore('agent')
  const b = createChatStore('plugin-x')
  assert.equal(createChatStore('agent'), a)
  await Promise.all([a.sendMessage('first'), b.sendMessage('second')])
  await Promise.all([a.loadSessions(), b.loadSessions()])
  assert.deepEqual(a.sessions.map(s => s.scope), ['agent'])
  assert.deepEqual(b.sessions.map(s => s.scope), ['plugin-x'])
  assert.notEqual(a.currentSessionId, b.currentSessionId)
  streams.get('first').onToken('one')
  streams.get('second').onToken('two')
  await streams.get('first').onDone()
  assert.equal(a.isStreaming, false)
  assert.equal(b.isStreaming, true)
  assert.equal(b.streamingToken, 'two')
  await streams.get('second').onDone()
  assert.deepEqual(a.messages.map(m => m.content), ['first', 'one'])
  assert.deepEqual(b.messages.map(m => m.content), ['second', 'two'])
})

test('临时 UA 仅切换当前标签，切回时恢复页面自定义值', () => {
  const ua = load('electron/utils/user-agent.ts')
  const page = { userAgent: 'Desktop/1.0' }
  const { webviewManager: manager } = load('electron/services/webview-manager.ts', {
    './store': { getPageById: () => page },
    '../../shared/device-profiles': load('shared/device-profiles.ts'),
    '../utils/user-agent': ua,
  })
  const refreshed = []
  const modes = []
  manager.forceReload = id => refreshed.push(id)
  for (const tabId of ['a', 'b']) {
    let value = page.userAgent
    const webContents = {
      isDestroyed: () => false, getUserAgent: () => value, setUserAgent: ua => { value = ua },
      debugger: { isAttached: () => true },
    }
    manager.views.set(tabId, { tabId, pageId: 'same', view: { webContents, setDevice: device => modes.push(!!device) } })
  }
  assert.equal(manager.toggleMobileView('a'), true)
  assert.equal(manager.getWebContents('a').getUserAgent(), ua.getMobileUserAgent())
  assert.equal(manager.isMobileView('b'), false)
  assert.equal(manager.toggleMobileView('a'), false)
  assert.equal(manager.getWebContents('a').getUserAgent(), 'Desktop/1.0')
  assert.deepEqual(modes, [true, false])
  assert.deepEqual(refreshed, ['a', 'a'])
})
