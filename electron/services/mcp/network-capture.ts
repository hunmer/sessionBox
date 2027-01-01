import type { NetworkArgs } from './tools/debug'

const sensitive = /cookie|authorization|token|secret|password|session|api[-_]?key|signature|credential|csrf|xsrf/i

export function safeUrl(raw: string) {
  const url = URL.parse(raw)
  if (!url) return raw.slice(0, 1024)
  url.username = url.password = url.hash = ''
  for (const key of new Set(url.searchParams.keys())) {
    if (sensitive.test(key)) url.searchParams.set(key, '[redacted]')
  }
  return url.href.slice(0, 1024)
}

function headers(input: Record<string, string> = {}) {
  const result: Record<string, string> = Object.create(null)
  let remaining = 4096
  for (const [name, value] of Object.entries(input)) {
    if (remaining <= 0) break
    const text = sensitive.test(name) ? '[redacted]' : String(value).slice(0, remaining)
    result[name.slice(0, 128)] = text
    remaining -= name.length + text.length + 4
  }
  return result
}

export function position(frame: { scriptId: string; lineNumber: number; columnNumber: number }) {
  return { scriptId: frame.scriptId, line: frame.lineNumber + 1, column: frame.columnNumber + 1 }
}

export function preview(obj?: { value?: unknown; description?: string; type?: string }) {
  if (!obj) return '[accessor]'
  const value = 'value' in obj ? obj.value : obj.description ?? obj.type
  return typeof value === 'string' ? value.slice(0, 1024) : value
}

export interface AsyncStack {
  description?: string
  callFrames: { scriptId: string; lineNumber: number; columnNumber: number; functionName?: string; url?: string }[]
  parent?: AsyncStack
}

export function trace(stack?: AsyncStack) {
  const frames = []
  for (let depth = 0; stack && depth < 8 && frames.length < 24; depth++, stack = stack.parent) {
    for (const frame of stack.callFrames.slice(0, 24 - frames.length)) {
      frames.push({ ...position(frame), name: frame.functionName?.slice(0, 120), url: safeUrl(frame.url ?? ''),
        depth, description: stack.description?.slice(0, 80) })
    }
  }
  return frames
}

interface RequestRecord {
  requestId: string
  time: number
  type: string
  method: string
  url: string
  status?: number
  mimeType?: string
  error?: string
  finished?: boolean
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string>
  postData?: string
  postDataTruncated?: boolean
  initiator?: ReturnType<typeof trace>
}

interface Entry { time: number; type: string; text: string; requestId?: string; opcode?: number }

export class NetworkCapture {
  private requests = new Map<string, RequestRecord>()
  private logs: Entry[] = []
  private frames: Entry[] = []
  private since = 0
  enabled = false

  initiator(requestId: string, frame: number) {
    const location = this.requests.get(requestId)?.initiator?.[frame]
    if (!location) throw Error('No initiator at this frame')
    return location
  }

  clear() {
    this.requests.clear()
    this.logs = []
    this.frames = []
    this.since = Date.now()
  }

  event(method: string, p: any) {
    if (!this.enabled) return
    const { requestId, request, response } = p
    const time = Date.now()
    const record = this.requests.get(requestId)
    switch (method) {
      case 'Network.requestWillBeSent':
      case 'Network.webSocketCreated': {
        this.requests.delete(requestId)
        if (this.requests.size >= 200) this.requests.delete(this.requests.keys().next().value!)
        const post = request?.postData
        this.requests.set(requestId, {
          requestId, time, type: request ? p.type : 'WebSocket', method: request?.method ?? 'GET',
          url: safeUrl(request?.url ?? p.url), requestHeaders: headers(request?.headers),
          postData: post?.slice(0, 8192), postDataTruncated: post?.length > 8192 || (!!request?.hasPostData && post == null),
          initiator: trace(p.initiator?.stack)
        })
        break
      }
      case 'Network.responseReceived':
        if (record) Object.assign(record, { status: response.status, mimeType: response.mimeType,
          responseHeaders: headers(response.headers) })
        break
      case 'Network.loadingFinished':
      case 'Network.loadingFailed':
        if (record) Object.assign(record, { finished: true, error: p.errorText })
        break
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived':
        this.frames.push({ time, requestId, type: method.endsWith('Sent') ? 'sent' : 'received',
          opcode: response.opcode, text: response.payloadData.slice(0, 4096) })
        if (this.frames.length > 200) this.frames.shift()
        break
      case 'Runtime.consoleAPICalled':
      case 'Runtime.exceptionThrown': {
        // Runtime.enable 会重放页面上较早的消息。
        if (p.timestamp < this.since) return
        const ex = p.exceptionDetails
        const text = ex ? ex.exception?.description ?? ex.text : p.args.slice(0, 12).map(preview).join(' ')
        this.logs.push({ time, type: p.type ?? 'exception', text: text.slice(0, 2048) })
        if (this.logs.length > 200) this.logs.shift()
      }
    }
  }

  async run({ op, filter, requestId, offset = 0, limit = 20 }: NetworkArgs,
    send: (method: string, params?: object) => Promise<any>) {
    if (op === 'start') {
      if (!this.enabled) {
        this.clear()
        this.enabled = true
        try {
          await send('Network.enable', { maxTotalBufferSize: 8_388_608, maxResourceBufferSize: 2_097_152, maxPostDataSize: 8192 })
          await send('Runtime.enable')
        } catch (error) {
          this.enabled = false
          throw error
        }
      }
      return { capturing: true }
    }
    if (op === 'stop') this.enabled = false
    if (op === 'clear') this.clear()
    if (op === 'stop' || op === 'clear') return { capturing: this.enabled }
    if (op === 'detail' || op === 'body') {
      const record = requestId && this.requests.get(requestId)
      if (!record) throw Error('Unknown or expired requestId')
      if (op === 'detail') return record
      if (!record.finished || record.error) throw Error('Request has not completed successfully')
      const { body, base64Encoded } = await send('Network.getResponseBody', { requestId })
      return { body: body.slice(offset, offset + 32768), base64Encoded, total: body.length, offset }
    }
    const data = op === 'console' ? this.logs : op === 'websocket' ? this.frames
      : [...this.requests.values()].map(({ requestId, time, type, method, url, status, finished, error }) =>
        ({ requestId, time, type, method, url, status, finished, error }))
    const items = data.filter(row => (!requestId || row.requestId === requestId) &&
      (!filter || JSON.stringify(row).toLowerCase().includes(filter.toLowerCase()))).reverse()
    return { capturing: this.enabled, total: items.length, items: items.slice(offset, offset + limit) }
  }
}
