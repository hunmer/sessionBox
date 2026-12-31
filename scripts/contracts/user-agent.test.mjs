import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './load.mjs'

const version = '152.0.7977.130'
function desktop() {
  const app = {}
  const ua = load('electron/utils/user-agent.ts', { electron: { app }, 'node:path': { join: () => 'preload.js' } }, {
    process: { platform: 'darwin', versions: { chrome: version } }, __dirname: '.'
  })
  ua.setupUserAgent()
  let send
  const session = {
    registerPreloadScript() {},
    webRequest: { onBeforeSendHeaders(_filter, fn) { send = fn } }
  }
  ua.installClientHintsRewrite(session)
  return {
    ...ua, app,
    headers(extra = {}, agent = ua.getUserAgent()) {
      let result
      send({ requestHeaders: { 'User-Agent': agent, ...extra } }, res => { result = res.requestHeaders })
      return result
    }
  }
}

test('默认桌面 UA 只报告 Chrome 主版本，完整版本仅在已有提示中返回', () => {
  const { getUserAgent, app, headers } = desktop()
  assert.equal(app.userAgentFallback, getUserAgent())
  assert.match(getUserAgent(), /Chrome\/152\.0\.0\.0 Safari\/537\.36$/)
  const basic = headers()
  assert.match(basic['Sec-CH-UA'], /"Google Chrome";v="152"/)
  assert.equal(basic['Sec-CH-UA-Platform'], '"macOS"')
  assert.equal(basic['Sec-CH-UA-Mobile'], '?0')
  assert.equal(Object.keys(basic).length, 4)
  const full = headers({ 'sec-ch-ua': 'old', 'Sec-CH-UA-Full-Version-List': '', 'Sec-CH-UA-Full-Version': '' })
  assert.equal(full['Sec-CH-UA'], undefined)
  assert.equal(full['sec-ch-ua'], basic['Sec-CH-UA'])
  assert.ok(full['Sec-CH-UA-Full-Version-List'].includes(`"Google Chrome";v="${version}"`))
  assert.equal(full['Sec-CH-UA-Full-Version'], `"${version}"`)
})

test('不覆盖自定义 UA，不给自定义 UA 或托盘移动模式新增提示', () => {
  const { getUserAgent, getMobileUserAgent, headers } = desktop()
  for (const ua of ['Other/1', 'Custom Chrome/122.0.0.0', getMobileUserAgent()]) {
    assert.equal(getUserAgent(ua), ua)
    assert.deepEqual(headers({}, ua), { 'User-Agent': ua })
  }
})
