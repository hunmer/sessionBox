// 用 Node.js 内置 fetch 直连本机 SessionBox，无需安装 MCP 客户端或 SDK。
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import process from 'node:process'

const port = Number(process.env.SESSIONBOX_PORT || 9527)
const protocol = '2025-06-18'

async function request(sid, method, params, notify = false) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  if (sid) {
    headers['Mcp-Session-Id'] = sid
    headers['MCP-Protocol-Version'] = protocol
  }
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: method ? 'POST' : 'DELETE', headers, redirect: 'error',
    signal: globalThis.AbortSignal.timeout(30000),
    body: method ? JSON.stringify({ jsonrpc: '2.0', id: notify ? undefined : randomUUID(), method, params }) : undefined
  })
  if (!response.ok) {
    if (response.status === 404 && sid) throw Error('HTTP 404，会话已失效。重新 open，检查任务状态，勿重放操作。')
    throw Error(`SessionBox HTTP ${response.status}`)
  }
  if (notify || !method) return
  const { error, result } = await response.json()
  if (error) throw Error(error.message)
  if (result?.isError) throw Error(result.content?.[0]?.text || '工具调用失败')
  return { result, session: response.headers.get('mcp-session-id') }
}

async function main() {
  const [sid, tool, json] = process.argv.slice(2)
  if (sid === 'open' && !tool) {
    const { session, result } = await request(null, 'initialize', {
      protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'sessionbox-skill', version: '1.0' }
    })
    if (!session || result?.protocolVersion !== protocol) throw Error('SessionBox 未返回兼容的 HTTP 会话')
    await request(session, 'notifications/initialized', {}, true)
    console.log(session)
    return
  }
  if (sid && tool === 'close') return request(sid)
  if (!sid || !['browser_space', 'browser_page', 'browser_network', 'browser_source', 'browser_debugger', 'browser_script'].includes(tool) || !json) {
    throw Error('用法为 open 或 <会话 ID> close 或 <会话 ID> <工具名> <JSON 参数>')
  }
  let args
  try { args = JSON.parse(json) } catch { throw Error('工具参数必须是合法的 JSON') }
  const { result } = await request(sid, 'tools/call', { name: tool, arguments: args })
  for (const item of result.content) {
    if (item.type === 'text') console.log(item.text)
    if (item.type === 'image') {
      const path = join(await mkdtemp(join(tmpdir(), 'sessionbox-')), 'page.jpg')
      await writeFile(path, Buffer.from(item.data, 'base64'), { mode: 0o600 })
      console.log(path)
    }
  }
}

main().catch(error => {
  console.error(error.cause?.code === 'ECONNREFUSED'
    ? `无法连接本机 ${port}，请确认 SessionBox 已运行并在设置中开启 MCP。`
    : error.message)
  process.exitCode = 1
})
