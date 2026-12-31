import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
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

async function probe(labels: string[], origin = 'https://www.midjourney.com') {
  const { midjourneyProbe } = await import('./external-auth-verification.ts')
  return runInNewContext(midjourneyProbe, {
    location: { origin },
    document: { querySelectorAll: () => labels.map(textContent => ({
      textContent, getAttribute: () => null, checkVisibility: () => true
    })) },
    localStorage: { length: 7 },
    indexedDB: { databases: async () => [{ name: 'private' }] }
  })
}

test('only visible login controls on the expected origin give an unambiguous verdict', async () => {
  assert.equal((await probe(['Log In'])).status, 'signed-out')
  assert.equal((await probe(['Sign Out'])).status, 'signed-in')
  assert.equal((await probe(['Log Out', 'Sign in'])).status, 'unknown')
  assert.equal((await probe([])).status, 'unknown')
  assert.equal((await probe(['Log Out'], 'https://example.com')).status, 'unknown')
})

test('storage diagnostics only expose aggregate counts', async () => {
  const result = await probe(['private text'])
  assert.equal(result.localStorageCount, 7)
  assert.equal(result.indexedDBCount, 1)
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('a changed page or a closed tab cannot confirm a login', async () => {
  const { verifyMidjourneyLogin } = await import('./external-auth-verification.ts')
  let page = 'https://www.midjourney.com/imagine'
  const wc = {
    isDestroyed: () => false,
    getURL: () => page,
    async executeJavaScriptInIsolatedWorld() {
      page = 'https://example.com/'
      return { status: 'signed-in' }
    }
  }
  assert.deepEqual(await verifyMidjourneyLogin(wc), { status: 'unknown', reason: 'navigated' })
  wc.isDestroyed = () => true
  assert.deepEqual(await verifyMidjourneyLogin(wc), { status: 'unknown', reason: 'closed' })
})

test('a transient login button does not override a stable signed-in page', async () => {
  const { verifyMidjourneyLogin } = await import('./external-auth-verification.ts')
  const statuses = ['signed-out', 'signed-in', 'signed-in']
  const result = await verifyMidjourneyLogin({
    isDestroyed: () => false,
    getURL: () => 'https://www.midjourney.com/imagine',
    executeJavaScriptInIsolatedWorld: async () => ({ status: statuses.shift() })
  })
  assert.equal(result.status, 'signed-in')
  assert.equal(statuses.length, 0)
})

test('both layouts isolate browser selection by tab', () => {
  for (const file of ['SplitView', 'SplitLayoutTree']) {
    const source = readFileSync(new URL('../../src/components/tabs/' + file + '.vue', import.meta.url), 'utf8')
    assert.match(source, /<ExternalAuthBanner\s+v-if="(\w+)"\s+:key="\1"\s+:tab-id="\1"/)
  }
})
