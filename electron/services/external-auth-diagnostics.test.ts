import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

test('write failures only retain recognized Electron codes, never exception contents', async () => {
  const { cookieFailure } = await import('./external-auth-diagnostics.ts')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_INVALID_PREFIX, EXCLUDE_PRIVATE_SECRET')), 'INVALID_PREFIX')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_FAILURE_TO_STORE')), 'FAILURE_TO_STORE')
  assert.equal(cookieFailure(new Error('Failed to set cookie - EXCLUDE_PRIVATE_SECRET')), 'UNKNOWN')
  assert.equal(cookieFailure(new TypeError('secret')), 'INVALID_ARGUMENT')
  assert.equal(cookieFailure(null), 'UNKNOWN')
})

const service = readFileSync(new URL('./external-auth-cdp.ts', import.meta.url), 'utf8')

test('missing storage samples are not reported as zero or compared', () => {
  assert.doesNotMatch(service, /storageComparison|localStorageCount|indexedDBCount/)
})

test('Chrome login never probes site storage', () => {
  assert.doesNotMatch(service, /indexedDB|localStorage|storageProbe|sampleExternalStorage/)
})

test('external diagnostics never navigate to a site or include cookie values in failures', () => {
  assert.doesNotMatch(service, /robots\.txt|Page\.navigate/)
  assert.match(service, /const reason = cookieFailure\(error\)/)
})
