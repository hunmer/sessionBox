import test from 'node:test'
import assert from 'node:assert/strict'
import * as zod from 'zod'
import { load } from '../../scripts/contracts/load.mjs'

const management = load('shared/data-management.ts', { zod })
const { parseBackup, mergeRows } = management

test('兼容旧账号分组备份，不从文件写入其他类别', () => {
  const backup = parseBackup('accounts', { version: 1, type: 'accounts', groups: [], containers: [], proxies: [] })
  assert.deepEqual(backup, { version: 1, type: 'accounts', groups: [], containers: [], pages: [], workspaces: [] })
})

test('拒绝类别不匹配、未知版本、错误字段和循环引用', () => {
  const data = { version: 1, type: 'bookmarks', bookmarks: [], bookmarkFolders: [] }
  assert.throws(() => parseBackup('accounts', data))
  assert.throws(() => parseBackup('bookmarks', { ...data, version: 2 }))
  assert.throws(() => parseBackup('bookmarks', { ...data, bookmarks: [{ id: '1' }] }))
  const folder = { id: 'a', name: 'A', parentId: 'b', order: 0 }
  assert.throws(() => mergeRows([folder], [{ ...folder, id: 'b', parentId: 'a' }]))
})

test('导入更新同 ID，保留其余记录', () => {
  const rows = [{ id: '1', name: '旧' }, { id: '2', name: '保留' }]
  assert.deepEqual(mergeRows(rows, [{ id: '1', name: '新' }]), [{ id: '1', name: '新' }, rows[1]])
})

test('主进程按类别导入和清空，保留其他业务数据、配置与扩展', async () => {
  let state
  const handlers = {}
  const store = load('electron/services/store.ts', {
    '../../shared/data-management': management,
    'electron-store': class {
      constructor({ defaults }) { state = structuredClone(defaults) }
      get store() { return structuredClone(state) }
      get(key) { return this.store[key] }
      set(key, value) { Object.assign(state, typeof key === 'string' ? { [key]: value } : key) }
    },
  })
  const ipc = load('electron/ipc/data.ts', {
    electron: { ipcMain: { handle: (key, handler) => { handlers[key] = handler } } },
    '../../shared/data-management': management, '../services/store': store,
    './proxy': { hotUpdateProxy: async () => {} },
  })
  ipc.registerDataIpc()
  state.extensions.push({ id: 'extension' })
  state.tabFreezeMinutes = 30
  state.proxies.push({ id: 'proxy', name: '代理' })
  const group = { id: 'group', name: '分组', order: 1, proxyId: 'proxy' }
  const input = { version: 1, type: 'accounts', groups: [group], containers: [] }
  await handlers['data:importBackup'](null, input)
  assert.deepEqual(state.groups, [group])
  await assert.rejects(handlers['data:importBackup'](null, { ...input, groups: [{}] }))
  assert.deepEqual(state.groups, [group])
  await handlers['data:clear'](null, 'proxies')
  assert.deepEqual(state.proxies, [])
  assert.equal(state.groups[0].proxyId, undefined)
  state.tabs.push({ id: 'open' })
  await assert.rejects(handlers['data:clear'](null, 'accounts'))
  assert.equal(state.groups.length, 1)
  state.tabs = []
  await handlers['data:clear'](null, 'accounts')
  assert.deepEqual(state.groups, [])
  assert.deepEqual(state.containers.map(row => row.id), ['default'])
  assert.deepEqual(state.workspaces.map(row => row.id), ['__default__'])
  assert.equal(state.tabFreezeMinutes, 30)
  assert.deepEqual(state.extensions, [{ id: 'extension' }])
})
