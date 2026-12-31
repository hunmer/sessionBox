import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { cookieFailure } from './external-auth-diagnostics.ts'
import { isGoogleLoginHost } from './external-auth-domains.ts'

const profile = '/profile dir/external-auth-profiles/chrome/default'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function setup() {
  const launches = [], logs = []
  const mocks = {
    'node:path': posix,
    'node:fs': {
      mkdirSync() {},
      existsSync: file => file === chrome,
      readlinkSync: file => { assert.equal(file, posix.join(profile, 'SingletonLock')); return 'host-name-1234' },
      appendFileSync: (_, line) => logs.push(JSON.parse(line)),
    },
    'node:child_process': {
      execFileSync: () => chrome + ' --user-data-dir=' + profile + ' --no-first-run --new-window',
      spawn(executable, args) {
        launches.push({ executable, args })
        const child = Object.assign(new EventEmitter(), { pid: 321, unref() {}, exitCode: null, signalCode: null })
        queueMicrotask(() => child.emit('spawn'))
        return child
      },
    },
    electron: { app: { getPath: () => '/profile dir' } },
    './browser-executable': { executableCandidates: () => [chrome] },
    './external-auth-diagnostics': { cookieFailure },
    './external-auth-domains': { isGoogleLoginHost },
    './external-auth-process': { waitForBrowserExit: async () => true },
  }
  const source = readFileSync(new URL('./external-auth-cdp.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source + '\nexport { importCookies, seedTargetCookies }', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const service = {}
  new Function('require', 'exports', 'process', outputText)(id => mocks[id] ?? {}, service, { platform: 'darwin' })
  return { service, launches, logs }
}

test('macOS 重启 SessionBox 后复用仍运行的专用 Chrome，不再向它请求无头调试端口', async () => {
  const { service, launches, logs } = setup()
  const url = 'https://site.test/login?state=secret'
  const result = await service.startExternalBrowserAuth('chrome', url, {}, '', url)
  assert.deepEqual(result, { ok: true, pending: true })
  assert.equal(launches.length, 1)
  assert.equal(launches[0].args[0], '--user-data-dir=' + profile)
  assert.equal(launches[0].args.at(-1), url)
  assert.equal(launches[0].args.some(a => /^--(remote-debugging|headless)/.test(a)), false)
  assert.equal(JSON.stringify(logs).includes('secret'), false)
})

test('专用 Chrome 仍在运行时同步提示彻底退出，不打开空白窗口', async () => {
  const { service, launches } = setup()
  const result = await service.completeExternalBrowserAuth('chrome', 'https://site.test', {}, '')
  assert.equal(result.ok, false)
  assert.match(result.error, /⌘Q/)
  assert.deepEqual(launches, [])
})

test('Midjourney 登录同步保留仅限主机的 Cookie，__Host- 不携带 domain', async () => {
  const { service, logs } = setup()
  const host = 'www.midjourney.com'
  const base = { domain: host, value: 'fixture', path: '/', secure: true, httpOnly: true, expires: -1 }
  const written = []
  const session = { cookies: {
    async set(details) {
      if (details.name.startsWith('__Host-') && 'domain' in details) throw new Error('EXCLUDE_INVALID_PREFIX')
      written.push(details)
    },
    async flushStore() {},
  } }
  const count = await service.importCookies(session, [
    { ...base, name: '__Host-session' },
    { ...base, name: '__Host-state' },
    { ...base, name: 'host' },
    { ...base, name: 'shared', domain: '.midjourney.com' },
    { ...base, name: 'google', domain: 'accounts.google.com' },
  ], new Set([host, 'accounts.google.com']), {})
  assert.deepEqual(logs.at(-1).failures, {})
  assert.equal(count, 4)
  assert.deepEqual(written.map(c => c.name), ['__Host-session', '__Host-state', 'host', 'shared'])
  for (const cookie of written.slice(0, 3)) {
    assert.equal('domain' in cookie, false)
    assert.equal(cookie.url, 'https://www.midjourney.com/')
  }
  assert.equal(written[3].domain, '.midjourney.com')
})

test('双向同步不把父域仅限主机的 Cookie 转移到子域', async () => {
  const { service } = setup()
  const parent = { name: 'parent', value: 'fixture', domain: 'midjourney.com', hostOnly: true, path: '/', secure: true }
  const session = { cookies: { get: async () => [parent], set: async () => {}, flushStore: async () => {} } }
  assert.equal(await service.importCookies(session, [parent], new Set(['www.midjourney.com']), {}), 0)
  const client = { send: () => assert.fail('不应向子域写入父域的主机 Cookie') }
  await service.seedTargetCookies(client, session, 'https://www.midjourney.com/explore')
})
