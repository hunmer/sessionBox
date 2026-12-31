import assert from 'node:assert/strict'
import test from 'node:test'

import { parseWindowsProcessIds, windowsProcessTreeKillArgs } from './external-auth-process.ts'
import { isGoogleLoginHost, midjourneyLoginPage } from './external-auth-domains.ts'

test('Midjourney starts and resumes on the site instead of replaying the OAuth handler', () => {
  const callback = 'https://www.midjourney.com/__/auth/handler?state=test'
  const google = 'https://accounts.google.com/v3/signin/identifier?redirect_uri=' + encodeURIComponent(callback)
  const page = 'https://www.midjourney.com/imagine'
  assert.equal(midjourneyLoginPage(callback), page)
  assert.equal(midjourneyLoginPage('https://www.midjourney.com/auth/signin'), page)
  assert.equal(midjourneyLoginPage(google, callback, page), page)
  assert.equal(midjourneyLoginPage(google, callback, 'https://example.org'), 'https://www.midjourney.com/')
  assert.equal(midjourneyLoginPage(google, page), page)
  assert.equal(midjourneyLoginPage('https://accounts.google.com/?redirect_uri=https://example.org', page), undefined)
})

test('Windows terminates the complete dedicated browser process tree', () => {
  assert.deepEqual(windowsProcessTreeKillArgs(4321), ['/PID', '4321', '/T', '/F'])
})

test('Windows profile process query ignores invalid and duplicate process ids', () => {
  assert.deepEqual(parseWindowsProcessIds('4321\r\ninvalid\r\n4322\r\n4321\r\n'), [4321, 4322])
})

test('Gemini is a target site, not a Google login host', () => {
  assert.equal(isGoogleLoginHost('accounts.google.com'), true)
  assert.equal(isGoogleLoginHost('gemini.google.com'), false)
})
