import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'

export interface McpListener {
  port: number
  close(): Promise<void>
}

interface Session {
  server: McpServer
  transport: SSEServerTransport | StreamableHTTPServerTransport
  expiry?: NodeJS.Timeout
}

// SDK 的 Streamable HTTP 传输也接受已解析的请求体。在交给它之前限制大小。
async function readJson(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) {
      req.resume()
      res.writeHead(413).end()
      return
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    res.writeHead(400).end('Invalid JSON')
  }
}

export async function listenMcp(
  port: number,
  register: (server: McpServer, sessionId: string, legacy: boolean) => void,
  disconnect: (sessionId: string) => void,
  idleMs = 30 * 60_000
): Promise<McpListener> {
  const sessions = new Map<string, Session>()

  async function connect(id: string, transport: Session['transport']) {
    const server = new McpServer({ name: 'sessionbox-mcp', version: '1.0.0' })
    const legacy = transport instanceof SSEServerTransport
    register(server, id, legacy)
    const session: Session = { server, transport }
    // HTTP 连接可复用或重连；仅 DELETE、会话空闲到期或停服时释放。
    if (!legacy) session.expiry = setTimeout(() => void server.close(), idleMs).unref()
    sessions.set(id, session)
    server.server.onclose = () => {
      clearTimeout(session.expiry)
      if (sessions.delete(id)) disconnect(id)
    }
    await server.connect(transport)
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { host, origin } = req.headers
    const localPort = req.socket.localPort
    if ((host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) ||
        (origin !== undefined && origin !== `http://${host}`)) {
      return res.writeHead(403).end('Forbidden')
    }
    const url = new URL(req.url || '/', `http://${host}`)
    if (req.method === 'GET' && url.pathname === '/sse') {
      const transport = new SSEServerTransport('/messages', res)
      return connect(transport.sessionId, transport)
    }
    if (req.method === 'POST' && url.pathname === '/messages') {
      const id = url.searchParams.get('sessionId')
      const transport = id && sessions.get(id)?.transport
      if (!(transport instanceof SSEServerTransport)) return res.writeHead(id ? 404 : 400).end()
      return transport.handlePostMessage(req, res)
    }
    if (url.pathname !== '/mcp') return res.writeHead(404).end()

    const id = req.headers['mcp-session-id']
    const body = req.method === 'POST' ? await readJson(req, res) : undefined
    if (res.writableEnded || res.destroyed || !http.listening) return
    if (id !== undefined) {
      const session = typeof id === 'string' ? sessions.get(id) : undefined
      if (!(session?.transport instanceof StreamableHTTPServerTransport)) return res.writeHead(404).end()
      session.expiry?.refresh()
      return session.transport.handleRequest(req, res, body)
    }
    if (!isInitializeRequest(body)) return res.writeHead(400).end('Missing MCP session')
    const sessionId = randomUUID()
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => sessionId,
      enableJsonResponse: true
    })
    await connect(sessionId, transport)
    try {
      await transport.handleRequest(req, res, body)
    } finally {
      if (!transport.sessionId) await transport.close()
    }
  }

  const http = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, '127.0.0.1', () => {
      http.off('error', reject)
      resolve()
    })
  })
  return {
    port: (http.address() as import('node:net').AddressInfo).port,
    async close() {
      if (!http.listening) return
      const stopped = new Promise<void>(resolve => http.close(() => resolve()))
      await Promise.allSettled([...sessions.values()].map(({ server }) => server.close()))
      http.closeAllConnections()
      await stopped
    }
  }
}
