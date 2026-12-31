import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

test('write failures only retain recognized Electron codes, never exception contents', async () => {
  const { cookieFailure } = await import('./external-auth-diagnostics.ts')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_INVALID_PREFIX, EXCLUDE_PRIVATE_SECRET')), 'INVALID_PREFIX')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_FAILURE_TO_STORE')), 'FAILURE_TO_STORE')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_PRIVATE_SECRET')), 'UNKNOWN')
  assert.equal(cookieFailure(new TypeError('secret')), 'INVALID_ARGUMENT')
  assert.equal(cookieFailure(null), 'UNKNOWN')
})

test('storage comparison is SessionBox minus Chrome, missing is not zero', async () => {
  const { storageComparison } = await import('./external-auth-diagnostics.ts')
  const chrome = { localStorageCount: 8, indexedDBCount: 0, extra: 'private' }
  const page = { localStorageCount: 6, indexedDBCount: 2, status: 'signed-out' }
  const result = storageComparison(chrome, page)
  assert.deepEqual(result.delta, { localStorageCount: -2, indexedDBCount: 2 })
  assert.doesNotMatch(JSON.stringify(result), /private|signed-out/)
  assert.deepEqual(storageComparison(undefined, page).delta, { localStorageCount: null, indexedDBCount: null })
  assert.equal(storageComparison({ ...chrome, indexedDBCount: -1 }, page).delta.indexedDBCount, null)
})

test('Chrome sample is origin-restricted and reads only aggregate counts', async () => {
  const { storageProbe } = await import('./external-auth-diagnostics.ts')
  const sample = (origin: string) => runInNewContext(storageProbe, {
    location: { origin },
    localStorage: { length: 5, getItem: assert.fail },
    indexedDB: { databases: async () => [{ name: 'private' }], open: assert.fail }
  })
  assert.equal(await sample('https://example.com'), null)
  const value = await sample('https://www.midjourney.com')
  assert.deepEqual({ ...value }, { localStorageCount: 5, indexedDBCount: 1 })
})

test('external sampling masks errors and drops unexpected fields', async () => {
  const { sampleExternalStorage } = await import('./external-auth-diagnostics.ts')
  const client = {
    async send(method, params) {
      if (method === 'Page.navigate') {
        assert.equal(params.url, 'https://www.midjourney.com/robots.txt')
        return { frameId: 'f' }
      }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 12 }
      assert.equal(method, 'Runtime.evaluate')
      assert.equal(params.contextId, 12)
      return { result: { value: { localStorageCount: 0, indexedDBCount: 1, extra: 'private' } } }
    }
  }
  assert.deepEqual(await sampleExternalStorage(client), { localStorageCount: 0, indexedDBCount: 1 })
  assert.deepEqual(await sampleExternalStorage({ send: async () => { throw new Error('private') } }), {
    reason: 'navigation', localStorageCount: null, indexedDBCount: null
  })
})
