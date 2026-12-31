import assert from 'node:assert/strict'
import { request } from 'node:http'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { listenMcp } from './transport.ts'

async function fixture(t: TestContext, idleMs?: number) {
  const opened: string[] = []
  const closed: string[] = []
  const disconnected = Promise.withResolvers<void>()
  const listener = await listenMcp(0, (server, sessionId, legacy) => {
    opened.push(sessionId)
    const index = opened.length
    for (const name of legacy ? ['space', 'page', 'legacy'] : ['space', 'page']) {
      server.tool(name, async () => ({ content: [{ type: 'text', text: String(index) }] }))
    }
  }, (sessionId) => {
    closed.push(sessionId)
    disconnected.resolve()
  }, idleMs)
  t.after(() => listener.close())
  return { listener, base: `http://127.0.0.1:${listener.port}`, opened, closed, disconnected: disconnected.promise }
}

function client(t: TestContext) {
  const client = new Client({ name: 'sessionbox-test', version: '1' })
  t.after(() => client.close())
  return client
}

test('Streamable HTTP advertises only compact tools and isolates clients until DELETE or stop', async t => {
  const { base, listener, opened, closed } = await fixture(t)
  const first = client(t)
  const second = client(t)
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', base))
  await first.connect(transport)
  await second.connect(new StreamableHTTPClientTransport(new URL('/mcp', base)))
  assert.deepEqual((await first.listTools()).tools.map(tool => tool.name), ['space', 'page'])
  assert.notEqual(opened[0], opened[1])
  assert.deepEqual((await first.callTool({ name: 'page' })).content, [{ type: 'text', text: '1' }])
  assert.deepEqual((await second.callTool({ name: 'page' })).content, [{ type: 'text', text: '2' }])
  await transport.terminateSession()
  assert.deepEqual(closed, [opened[0]])
  const stale = await fetch(base + '/mcp', { headers: { 'Mcp-Session-Id': opened[0] } })
  assert.equal(stale.status, 404)
  await listener.close()
  assert.deepEqual(closed, opened)
})

test('legacy SSE keeps full tools and releases only its session on disconnect', { timeout: 5000 }, async t => {
  const { base, opened, closed, disconnected } = await fixture(t)
  const legacy = client(t)
  await legacy.connect(new SSEClientTransport(new URL('/sse', base)))
  assert.deepEqual((await legacy.listTools()).tools.map(tool => tool.name), ['space', 'page', 'legacy'])
  assert.equal((await fetch(base + '/mcp', { headers: { 'Mcp-Session-Id': opened[0] } })).status, 404)
  await legacy.close()
  await disconnected
  assert.deepEqual(closed, opened)
})

test('HTTP sessions abandoned without DELETE expire', { timeout: 5000 }, async t => {
  const { base, opened, closed, disconnected } = await fixture(t, 150)
  const agent = client(t)
  await agent.connect(new StreamableHTTPClientTransport(new URL('/mcp', base)))
  await agent.close()
  await disconnected
  assert.deepEqual(closed, opened)
})

test('reject foreign web origins, untrusted Host and unknown sessions before registration', async t => {
  const { base, opened } = await fixture(t)
  for (const path of ['/mcp', '/sse', '/messages']) {
    const response = await fetch(base + path, { headers: { Origin: 'https://outside.example' } })
    assert.equal(response.status, 403)
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
  }
  const status = await new Promise((resolve, reject) => {
    const req = request(base + '/mcp', { headers: { Host: 'outside.example' } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 403)
  assert.equal((await fetch(base + '/mcp', { method: 'POST', body: '{}' })).status, 400)
  assert.equal((await fetch(base + '/mcp', { headers: { 'Mcp-Session-Id': 'unknown' } })).status, 404)
  assert.deepEqual(opened, [])
})
