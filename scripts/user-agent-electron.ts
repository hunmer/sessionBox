// pnpm test:ua — 用临时配置和本地服务器检查两种标签宿主，不访问外部网站。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { applyUserAgent, getUserAgent, installClientHintsRewrite, setupUserAgent } from '../electron/utils/user-agent.ts'

const require = createRequire(import.meta.url)
const { app, BrowserWindow, WebContentsView, webContents } = require('electron') as typeof import('electron')
const { ElectronChromeExtensions } = require('electron-chrome-extensions')
app.setPath('userData', mkdtempSync(join(app.getPath('temp'), 'sessionbox-ua-')))
app.dock?.hide()
setupUserAgent()

// 在页面第一段脚本中取样，避免 DOM 就绪后的修改掩盖初始值。
const probe = `async () => ({
  ua: navigator.userAgent,
  appVersion: navigator.appVersion,
  globals: Object.getOwnPropertyNames(globalThis).filter(k =>
    /electron|session-?box/i.test(k) || ['require','module','process','Buffer','ipcRenderer','api'].includes(k)),
  vendor: navigator.vendor,
  chrome: typeof globalThis.chrome,
  brands: navigator.userAgentData?.brands,
  json: navigator.userAgentData?.toJSON(),
  hints: await navigator.userAgentData?.getHighEntropyValues(['fullVersionList','uaFullVersion'])
})`

const requests = new Map<string, IncomingHttpHeaders>()
const server = createServer(({ url, headers }, res) => {
  requests.set(url!, headers)
  res.setHeader('Cache-Control', 'no-store')
  if (url === '/worker.js' || url === '/sw.js') {
    res.setHeader('Content-Type', 'text/javascript')
    res.end(url === '/worker.js'
      ? `(${probe})().then(result => postMessage(result))`
      : `const sample = (${probe})(); onmessage = e => e.waitUntil(sample.then(result => e.source.postMessage(result)))`)
    return
  }
  res.setHeader('Content-Type', 'text/html')
  res.end(`<script>window.sample = (${probe})()</script>${url === '/' ? '<iframe src="/frame"></iframe>' : ''}`)
})

async function check(wc: Electron.WebContents, url: string) {
  requests.clear()
  applyUserAgent(wc)
  installClientHintsRewrite(wc.session, join(import.meta.dirname, '../out/preload/user-agent.js'))
  const extensions = new ElectronChromeExtensions({ session: wc.session, license: 'GPL-3.0' })
  await extensions.whenReady()
  await wc.loadURL(url)
  const samples = await wc.executeJavaScript(`(async () => {
    const worker = new Worker('/worker.js')
    const dedicated = new Promise(resolve => worker.onmessage = e => resolve(e.data))
    await navigator.serviceWorker.register('/sw.js')
    const sw = await navigator.serviceWorker.ready
    const service = new Promise(resolve => navigator.serviceWorker.onmessage = e => resolve(e.data))
    sw.active.postMessage('read')
    return [await sample, await frames[0].sample, await dedicated, await service]
  })()`)

  const full = process.versions.chrome
  const major = full.split('.')[0]
  for (const [i, path] of ['/', '/frame', '/worker.js', '/sw.js'].entries()) {
    const name = wc.getType() + ' ' + path
    const sample = samples[i]
    const headers = requests.get(path)
    assert.ok(headers, name)
    assert.deepEqual(sample.globals, [], name)
    assert.doesNotMatch(JSON.stringify(sample), /electron|session-?box/i, name)
    assert.equal(headers['user-agent'], getUserAgent(), name)
    assert.equal(sample.ua, headers['user-agent'], name)
    assert.ok(sample.ua.endsWith(` Chrome/${major}.0.0.0 Safari/537.36`), name)
    assert.equal(sample.appVersion, sample.ua.slice('Mozilla/'.length), name)
    if (i < 2) {
      assert.equal(sample.vendor, 'Google Inc.', name)
      assert.equal(sample.chrome, 'object', name)
    }
    assert.deepEqual(sample.json.brands, sample.brands, name)
    assert.deepEqual(sample.hints.brands, sample.brands, name)
    assert.equal(sample.hints.uaFullVersion, full, name)
    for (const brand of ['Chromium', 'Google Chrome']) {
      assert.ok(sample.brands.some(b => b.brand === brand && b.version === major), name)
      assert.ok(sample.hints.fullVersionList.some(b => b.brand === brand && b.version === full), name)
    }
    const brands = sample.brands.map(b => `"${b.brand}";v="${b.version}"`).join(', ')
    assert.equal(headers['sec-ch-ua'], brands, name)
    assert.equal(headers['sec-ch-ua-platform'], JSON.stringify(sample.json.platform), name)
    assert.equal(headers['sec-ch-ua-mobile'], '?0', name)
    assert.equal(sample.json.mobile, false, name)
    console.log('通过', name, brands, '宿主接口', sample.globals)
  }
}

const timeout = setTimeout(() => { console.error('网页检测超时'); app.exit(1) }, 15000)
app.whenReady().then(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/`
  console.log(new Date().toISOString(), process.platform, process.versions.chrome, url)
  const view = new WebContentsView()
  await check(view.webContents, url)
  const { cacheFaviconFromUrl } = await import('../electron/services/favicon-cache.ts')
  await cacheFaviconFromUrl(url + 'favicon.ico', '127.0.0.1')
  assert.equal(requests.get('/favicon.ico')?.['user-agent'], getUserAgent())
  assert.equal(requests.get('/favicon.ico')?.['sec-ch-ua'], requests.get('/')?.['sec-ch-ua'])
  console.log('通过 favicon.ico')
  view.webContents.close()

  const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } })
  await host.loadURL('about:blank')
  const id = await host.webContents.executeJavaScript(`new Promise(resolve => {
    const tag = document.createElement('webview')
    tag.partition = 'persist:container-ua-test'
    tag.useragent = ${JSON.stringify(getUserAgent())}
    tag.src = 'about:blank'
    tag.addEventListener('dom-ready', () => resolve(tag.getWebContentsId()), { once: true })
    document.body.append(tag)
  })`)
  const guest = webContents.fromId(id)
  assert.ok(guest)
  await check(guest, url)
  host.destroy()
  server.close()
  clearTimeout(timeout)
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
