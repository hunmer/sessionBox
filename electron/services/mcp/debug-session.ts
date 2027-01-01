import type { DebugArgs, SourceArgs } from './tools/debug'
import { formatScript } from './format-script'
import { NetworkCapture, position, preview, safeUrl, trace, type AsyncStack } from './network-capture'

interface Script { scriptId: string; url: string; startLine: number; startColumn: number; endLine: number }
interface Frame {
  functionName: string
  location: { scriptId: string; lineNumber: number; columnNumber: number }
  scopeChain: { type: string; object: { objectId?: string } }[]
}
interface Pause { asyncStackTrace?: AsyncStack; reason: string; hitBreakpoints?: string[]; callFrames: Frame[] }

export class DebugSession {
  readonly network = new NetworkCapture()
  private readonly api: Electron.Debugger
  private readonly attachedHere: boolean
  private scripts = new Map<string, Script>()
  private breakpoints = new Map<string, { url?: string; scriptId?: string; line?: number; column?: number }>()
  private pretty?: { script: Script; map: ReturnType<typeof formatScript> }
  private paused?: Pause
  private enabled = false
  private closed = false
  private networkUsed = false
  private runtimeUsed = false
  busy = false

  constructor(readonly wc: Electron.WebContents, private onPause: () => void, private onClose: () => void) {
    this.api = wc.debugger
    this.attachedHere = !this.api.isAttached()
    if (this.attachedHere) this.api.attach('1.3')
    this.api.on('message', this.message)
    this.api.once('detach', this.detached)
  }

  get isPaused() { return !!this.paused }

  private message = (_: unknown, method: string, p: any, sessionId?: string) => {
    if (sessionId || this.closed) return
    this.network.event(method, p)
    if (!this.enabled) return
    switch (method) {
      case 'Debugger.scriptParsed': {
        if (p.executionContextAuxData?.isDefault === false || p.scriptLanguage === 'WebAssembly') return
        const { scriptId, url, startLine, startColumn, endLine } = p
        if (this.scripts.size >= 2000) this.scripts.delete(this.scripts.keys().next().value!)
        this.scripts.set(scriptId, { scriptId, url: safeUrl(url), startLine, startColumn, endLine })
        break
      }
      case 'Runtime.executionContextsCleared':
        this.scripts.clear()
        this.pretty = undefined
        this.paused = undefined
        for (const [id, bp] of this.breakpoints) if (bp.scriptId) this.breakpoints.delete(id)
        break
      case 'Debugger.paused':
        this.paused = p
        this.onPause()
        break
      case 'Debugger.resumed':
        this.paused = undefined
    }
  }

  private detached = () => this.close(true)

  close(detached = false) {
    if (this.closed) return
    this.closed = true
    this.onClose()
    this.api.removeListener('message', this.message)
    this.api.removeListener('detach', this.detached)
    this.network.clear()
    this.scripts.clear()
    if (detached || this.wc.isDestroyed() || !this.api.isAttached()) return
    // 接管事件是同步的。按顺序发出清理命令，不能等到下一次接管后才解除断点。
    const cleanup = (method: string, params?: object) => {
      void this.api.sendCommand(method, params).catch(() => {})
    }
    for (const [breakpointId, bp] of this.breakpoints) {
      if (bp.url !== undefined) cleanup('DOMDebugger.removeXHRBreakpoint', { url: bp.url })
      else cleanup('Debugger.removeBreakpoint', { breakpointId })
    }
    if (this.paused) cleanup('Debugger.resume')
    if (this.enabled) cleanup('Debugger.disable')
    if (this.networkUsed) cleanup('Network.disable')
    if (this.runtimeUsed) cleanup('Runtime.disable')
    // UA 覆盖可能已持有调试器，不能断开它。
    if (this.attachedHere) this.api.detach()
  }

  send = async (method: string, params?: object) => {
    if (this.closed) throw Error('Debug session ended')
    if (method === 'Network.enable') this.networkUsed = true
    if (method === 'Runtime.enable' && this.runtimeUsed) return {}
    const result = await this.api.sendCommand(method, params)
    if (this.closed) throw Error('Debug session ended')
    if (method === 'Runtime.enable') this.runtimeUsed = true
    return result
  }

  async enable() {
    if (this.enabled) return
    this.enabled = true
    try {
      await this.send('Runtime.enable')
      await this.send('Debugger.enable')
      await this.send('Debugger.setAsyncCallStackDepth', { maxDepth: 8 })
    } catch (error) {
      this.close()
      throw error
    }
  }

  private async format(script: Script) {
    if (this.pretty?.script === script) return this.pretty.map
    const { scriptSource } = await this.send('Debugger.getScriptSource', { scriptId: script.scriptId })
    const map = formatScript(scriptSource, script)
    this.pretty = { script, map }
    return map
  }

  private display(location: Frame['location']) {
    const point = position(location)
    if (this.pretty?.script.scriptId !== point.scriptId) return point
    return { ...point, formatted: this.pretty.map.formatted(point) }
  }

  async source({ op, scriptId, filter, query, line, column, requestId, frame = 0, formatted, offset = 0, limit = 20 }: SourceArgs) {
    await this.enable()
    const caller = op === 'read' && requestId ? this.network.initiator(requestId, frame) : undefined
    if (caller) scriptId = caller.scriptId
    const script = scriptId ? this.scripts.get(scriptId) : undefined
    if (scriptId && !script) throw Error('Unknown scriptId. List scripts again after navigation.')
    if (formatted && op !== 'list') {
      if (!script) throw Error('Formatting requires scriptId or a request initiator')
      const map = await this.format(script)
      if (op === 'search' && !query) throw Error('search requires query')
      const lines = map.text.split(/\r\n?|\n|\u2028|\u2029/)
      if (op === 'read') {
        const start = caller ? map.formatted(caller) : { line: line ?? 1, column: column ?? 1 }
        const original = map.original(start)
        const block = lines.slice(start.line - 1, start.line - 1 + limit).join('\n').slice(start.column - 1)
        return { scriptId, formatted: true, ...start, original, source: block.slice(0, 32768), truncated: block.length > 32768 }
      }
      const items = []
      let matches = 0
      for (const [i, text] of lines.entries()) {
        const index = text.indexOf(query!)
        if (index < 0 || matches++ < offset) continue
        if (items.length === limit) return { items, nextOffset: offset + limit }
        const hit = { line: i + 1, column: index + 1 }
        items.push({ scriptId, ...hit, formatted: true, original: map.original(hit),
          text: text.slice(Math.max(0, index - 120), index + 240) })
      }
      return { items }
    }
    if (op === 'read') {
      if (!script) throw Error('read requires scriptId or requestId')
      if (caller) { line = caller.line; column = caller.column }
      const { scriptSource } = await this.send('Debugger.getScriptSource', { scriptId })
      const start = (line ?? script.startLine + 1) - 1 - script.startLine
      const col = (column ?? (start ? 1 : script.startColumn + 1)) - 1 - (start ? 0 : script.startColumn)
      if (start < 0 || col < 0 || start + script.startLine > script.endLine) throw Error('Outside script')
      let index = 0
      for (let i = 0; i < start; i++) {
        index = scriptSource.indexOf('\n', index) + 1
        if (!index) throw Error('Outside script')
      }
      const end = scriptSource.indexOf('\n', index)
      if (index + col > (end < 0 ? scriptSource.length : end)) throw Error('Outside line')
      const block = scriptSource.slice(index + col, index + col + 32769).split(/\r?\n/, limit).join('\n')
      return { scriptId, line: start + script.startLine + 1, source: block.slice(0, 32768), truncated: block.length > 32768 }
    }
    const scripts = script ? [script] : [...this.scripts.values()].filter(s => !filter || s.url.includes(filter))
    if (op === 'list') return { total: scripts.length, items: scripts.slice(offset, offset + limit).map(s =>
      ({ scriptId: s.scriptId, url: s.url, line: s.startLine + 1, column: s.startColumn + 1, endLine: s.endLine + 1 })) }
    if (!query) throw Error('search requires query')
    const items = []
    let next = script ? 0 : offset
    let nextMatch: number | undefined
    // 每次最多检查 40 个脚本。大页面可以继续翻页，或按 URL 缩小范围。
    for (const s of scripts.slice(next, next + 40)) {
      const { result } = await this.send('Debugger.searchInContent', { scriptId: s.scriptId, query, caseSensitive: true })
      next++
      const first = script ? offset : 0
      const count = Math.min(result.length - first, limit - items.length)
      if (first + count < result.length) nextMatch = first + count
      for (const match of result.slice(first, first + count)) {
        const index = match.lineContent.indexOf(query)
        if (index < 0) continue
        items.push({ scriptId: s.scriptId, url: s.url, line: s.startLine + match.lineNumber + 1,
          column: index + 1 + (match.lineNumber ? 0 : s.startColumn),
          text: match.lineContent.slice(Math.max(0, index - 120), index + 240) })
      }
      if (items.length >= limit) break
    }
    return { items, nextOffset: script ? nextMatch : next < scripts.length ? next : undefined,
      moreInScript: !script && nextMatch ? { scriptId: scripts[next - 1].scriptId, offset: nextMatch } : undefined }
  }

  async debug({ op, scriptId, selector, formatted, line, column = 1, condition, breakpointId, url, frame = 0, scope = 0,
    offset = 0, limit = 20 }: DebugArgs) {
    await this.enable()
    switch (op) {
      case 'listeners': {
        if (!selector) throw Error('listeners requires CSS selector')
        const { root } = await this.send('DOM.getDocument', { depth: 0 })
        const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector })
        if (!nodeId) throw Error('No matching element')
        const objectGroup = 'sessionbox-listeners'
        try {
          const { object } = await this.send('DOM.resolveNode', { nodeId, objectGroup })
          const { listeners } = await this.send('DOMDebugger.getEventListeners', { objectId: object.objectId, depth: 1 })
          return { total: listeners.length, items: listeners.slice(offset, offset + limit).map((l: any) => ({
            type: l.type, capture: l.useCapture, passive: l.passive, once: l.once,
            ...this.display(l), url: this.scripts.get(l.scriptId)?.url
          })) }
        } finally {
          await this.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
        }
      }
      case 'set': {
        const script = scriptId && this.scripts.get(scriptId)
        if (!script || !line) throw Error('set requires current scriptId and line')
        const point = formatted ? (await this.format(script)).original({ line, column }) : { line, column }
        const location = { scriptId, lineNumber: point.line - 1, columnNumber: point.column - 1 }
        const result = await this.send('Debugger.setBreakpoint', { location, condition })
        const actual = this.display(result.actualLocation)
        this.breakpoints.set(result.breakpointId, actual)
        return { breakpointId: result.breakpointId, ...actual }
      }
      case 'xhr': {
        if (!url) throw Error('xhr requires a URL substring')
        await this.send('DOMDebugger.setXHRBreakpoint', { url })
        this.breakpoints.set('xhr:' + url, { url })
        return { breakpointId: 'xhr:' + url }
      }
      case 'remove': {
        const bp = breakpointId && this.breakpoints.get(breakpointId)
        if (!bp || !breakpointId) throw Error('Unknown breakpointId')
        if (bp.url !== undefined) await this.send('DOMDebugger.removeXHRBreakpoint', { url: bp.url })
        else await this.send('Debugger.removeBreakpoint', { breakpointId })
        this.breakpoints.delete(breakpointId)
        break
      }
      case 'variables': {
        const objectId = this.paused?.callFrames[frame]?.scopeChain[scope]?.object.objectId
        if (!objectId) throw Error('Expected a paused frame and scope from status')
        const { result } = await this.send('Runtime.getProperties', { objectId, ownProperties: true })
        return { total: result.length, items: result.slice(offset, offset + limit).map((item: any) =>
          ({ name: item.name, value: preview(item.value) })) }
      }
      case 'pause':
        if (!this.paused) await this.send('Debugger.pause')
        break
      case 'resume': case 'stepInto': case 'stepOver': case 'stepOut': {
        if (!this.paused) throw Error('Page is not paused')
        // Chromium 可能先确认单步命令，再发 resumed。不能将旧栈返回为下一次暂停。
        const previous = this.paused
        await this.send('Debugger.' + op)
        if (this.paused === previous) this.paused = undefined
        break
      }
    }
    return { paused: this.isPaused, reason: this.paused?.reason, hitBreakpoints: this.paused?.hitBreakpoints,
      breakpoints: [...this.breakpoints].map(([breakpointId, bp]) => ({ breakpointId, ...bp })),
      asyncFrames: trace(this.paused?.asyncStackTrace),
      frames: this.paused?.callFrames.slice(offset, offset + limit).map((f, i) => ({
        frame: offset + i, name: f.functionName, ...this.display(f.location), url: this.scripts.get(f.location.scriptId)?.url,
        scopes: f.scopeChain.map(s => s.type)
      })) }
  }
}
