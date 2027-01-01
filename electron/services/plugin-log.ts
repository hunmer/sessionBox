import { closeSync, openSync, readSync, appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'

const MAX_LOG_SIZE = 5 * 1024 * 1024

export function pluginLogPath(userDataPath: string, pluginId: string): string {
  return join(userDataPath, 'logs', 'plugins', `plugin-${encodeURIComponent(pluginId)}.log`)
}

export function ensurePluginLog(userDataPath: string, pluginId: string): string {
  const path = pluginLogPath(userDataPath, pluginId)
  mkdirSync(join(userDataPath, 'logs', 'plugins'), { recursive: true })
  if (!existsSync(path)) writeFileSync(path, '', 'utf8')
  return path
}

export function writePluginLog(userDataPath: string, pluginId: string, level: string, message: string, ...args: unknown[]): void {
  const path = ensurePluginLog(userDataPath, pluginId)
  try {
    if (statSync(path).size > MAX_LOG_SIZE) {
      renameSync(path, `${path}.old`)
    }
  } catch {
    // Rotation failure must not prevent logging.
  }
  const text = format(message, ...args)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer ***')
  const line = `${new Date().toISOString()} [${level}] ${text}\n`
  appendFileSync(path, line, 'utf8')
  for (const send of subscribers.get(path) || []) send(line)
}

const subscribers = new Map<string, Set<(text: string) => void>>()

/** 读取末尾 256 KiB；订阅按路径分组，日志轮转后继续收到新记录。 */
export function followPluginLog(userDataPath: string, pluginId: string, send: (text: string) => void) {
  const path = ensurePluginLog(userDataPath, pluginId)
  const size = statSync(path).size
  const buffer = Buffer.alloc(Math.min(size, 256 * 1024))
  const fd = openSync(path, 'r')
  try {
    const length = readSync(fd, buffer, 0, buffer.length, size - buffer.length)
    const text = buffer.toString('utf8', 0, length)
    send(size > length ? text.slice(text.indexOf('\n') + 1) : text)
  } finally {
    closeSync(fd)
  }
  const group = subscribers.get(path) ?? new Set<(text: string) => void>()
  group.add(send)
  subscribers.set(path, group)
  return () => {
    group.delete(send)
    if (!group.size) subscribers.delete(path)
  }
}
