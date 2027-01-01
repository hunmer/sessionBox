import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'

import { pluginLogPath, writePluginLog } from './plugin-log.ts'

test('plugin logs are isolated, timestamped, and redact common credentials', () => {
  const root = mkdtempSync(join(tmpdir(), 'sessionbox-plugin-log-'))
  try {
    writePluginLog(root, 'plugin.a', 'INFO', 'started %s', 'Bearer abcdefgh12345678')
    writePluginLog(root, 'plugin.b', 'ERROR', 'failed')

    const a = readFileSync(pluginLogPath(root, 'plugin.a'), 'utf8')
    const b = readFileSync(pluginLogPath(root, 'plugin.b'), 'utf8')
    assert.match(a, /^\d{4}-\d{2}-\d{2}T.* \[INFO\] started Bearer \*\*\*/)
    assert.doesNotMatch(a, /abcdefgh12345678|failed/)
    assert.match(b, /\[ERROR\] failed/)
    assert.doesNotMatch(b, /started/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('untrusted plugin IDs cannot escape the log directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'sessionbox-plugin-log-'))
  try {
    const path = pluginLogPath(root, '../../outside')
    assert.equal(relative(join(root, 'logs', 'plugins'), path).startsWith('..'), false)
    writePluginLog(root, '../../outside', 'WARN', 'safe')
    assert.match(readFileSync(path, 'utf8'), /safe/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('实时日志先读历史，再推送当前插件的脱敏记录，关闭后停止推送', async () => {
  const { followPluginLog } = await import('./plugin-log.ts')
  const root = mkdtempSync(join(tmpdir(), 'sessionbox-log-view-'))
  try {
    writePluginLog(root, 'a', 'INFO', 'history')
    const events: string[] = []
    const stop = followPluginLog(root, 'a', text => events.push(text))
    writePluginLog(root, 'b', 'WARN', 'unrelated')
    writePluginLog(root, 'a', 'ERROR', 'Bearer abcdefgh12345678')
    stop()
    writePluginLog(root, 'a', 'INFO', 'after')
    assert.equal(events.length, 2)
    assert.match(events[0], /history/)
    assert.match(events[1], /ERROR.*Bearer \*\*\*/)
    assert.doesNotMatch(events.join(''), /unrelated|abcdefgh|after/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
