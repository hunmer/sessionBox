import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'

test('external login never terminates Chrome or Edge processes', () => {
  const source = readFileSync(new URL('./external-auth-cdp.ts', import.meta.url), 'utf8')
  assert.equal(/taskkill|\.kill\(|SIGTERM|stopVisibleBrowser/.test(source), false)
})

test('a running browser blocks sync, then normal exit allows retry', async () => {
  const { waitForBrowserExit } = await import('./external-auth-process.ts')
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })
  assert.equal(await waitForBrowserExit(child, 5), false)
  assert.equal(child.listenerCount('exit'), 0)
  const waiting = waitForBrowserExit(child, 1000)
  child.emit('exit', 0)
  assert.equal(await waiting, true)
  assert.equal(await waitForBrowserExit(undefined), true)
})

const ipc = readFileSync(new URL('../ipc/tab.ts', import.meta.url), 'utf8')
const banner = readFileSync(new URL('../../src/components/tabs/ExternalAuthBanner.vue', import.meta.url), 'utf8')

test('site controls are not interpreted as proof of authentication', () => {
  assert.doesNotMatch(ipc, /verify\w*Login\(|executeJavaScriptInIsolatedWorld/)
})

test('resuming a page does not collect website storage', () => {
  assert.doesNotMatch(ipc, /storage-comparison|localStorageCount|indexedDBCount/)
})

test('a changed page or a closed tab cannot confirm a login', () => {
  assert.match(ipc, /webcontents-destroyed/)
  assert.match(ipc, /目标标签已关闭/)
  assert.doesNotMatch(ipc, /signed-in/)
})

test('a transient login button never triggers a signed-in notification', () => {
  assert.doesNotMatch(banner, /signed-in|显示已登录/)
  assert.match(banner, /请在页面确认登录状态/)
})

test('both layouts isolate browser selection by tab', () => {
  for (const file of ['SplitView', 'SplitLayoutTree']) {
    const source = readFileSync(new URL('../../src/components/tabs/' + file + '.vue', import.meta.url), 'utf8')
    assert.match(source, /<ExternalAuthBanner\s+v-if="(\w+)"\s+:key="\1"\s+:tab-id="\1"/)
  }
})
