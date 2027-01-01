import type { HttpTask } from './plugin-http'

type Result = { status: number; text: string }

export function jsonResult(res: Result) {
  let data
  try { data = JSON.parse(res.text) } catch { throw new Error('接口未返回 JSON，HTTP ' + res.status) }
  if (res.status >= 400 || data?.error) throw new Error(data?.error?.message || data?.detail || 'HTTP ' + res.status)
  return data
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    function stop() { clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener('abort', stop, { once: true })
  })
}

export async function pollTask<T extends Result>(task: HttpTask, id: string, get: (path: string) => Promise<T>,
  update: (state: string, percent?: number) => void, signal: AbortSignal, resume = false) {
  if (!id || id === '.' || id === '..') throw new Error('任务编号无效')
  const path = task.path.replace(':id', encodeURIComponent(id))
  for (let i = 0; i < (task.attempts ?? 150); i++) {
    signal.throwIfAborted()
    if (!resume || i) await delay(task.intervalMs ?? 3000, signal)
    signal.throwIfAborted()
    const response = await get(path)
    signal.throwIfAborted()
    if (response.status === 404 && i < (task.retryNotFound ?? 0)) continue
    const data = jsonResult(response)
    const state = data?.[task.status ?? 'status']
    if (typeof state !== 'string' || !state) throw new Error('未返回任务状态')
    const progress = data[task.progress ?? 'progress']
    update(state, typeof progress === 'number' && progress >= 0 && progress <= 100 ? progress : undefined)
    if (task.success.includes(state)) return response
    if (task.failure.includes(state)) throw new Error('任务未完成：' + state)
  }
  throw new Error('等待超时，可从历史继续查询')
}
