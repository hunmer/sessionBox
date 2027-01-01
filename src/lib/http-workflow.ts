import type { HttpForm, HttpParam, HttpTask, HttpUpload } from '../../shared/plugin-http'

type Result = { status: number; text: string }
export type TaskEntry = { id: string; status: string; time: number; title?: string; count?: number }

export function historyKey(plugin: string, route: string, page: string) {
  return 'plugin.tasks.' + JSON.stringify([plugin, route, page])
}

export function mergeHistory(items: TaskEntry[], entry: TaskEntry, limit: number) {
  return [entry, ...items.filter(item => item.id !== entry.id)].slice(0, limit)
}

export function visible(form: HttpForm, name: string, fields: HttpParam[], values: unknown[]) {
  const rule = form.showWhen?.[name]
  if (!rule) return true
  const value = values[fields.findIndex(f => f.name === rule.field)]
  return rule.equals !== undefined ? value === rule.equals : value != null && String(value).trim() !== ''
}

// 只过滤本次请求，不修改草稿。重新显示时保留先前设置的值。
export function linkedValues(form: HttpForm, fields: HttpParam[], values: unknown[]) {
  const fixed = form.task?.submit
  return fields.map(({ name }, i) => {
    if (fixed && Object.hasOwn(fixed, name)) return fixed[name]
    return visible(form, name, fields, values) ? values[i] : undefined
  })
}

function dataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片'))
    reader.readAsDataURL(file)
  })
}

export function jsonResult(res: Result) {
  let data
  try { data = JSON.parse(res.text) } catch { throw new Error('接口未返回 JSON，HTTP ' + res.status) }
  if (res.status >= 400 || data?.error) throw new Error(data?.error?.message || data?.detail || 'HTTP ' + res.status)
  return data
}

export async function uploadImage(config: HttpUpload, file: File,
  send: (path: string, body: Record<string, string>) => Promise<Result>, read = dataUrl): Promise<string> {
  if (!config.accept.includes(file.type)) throw new Error('请选择 ' + config.accept.map(t => t.split('/')[1]).join('、') + ' 图片')
  if (!file.size || file.size > config.maxMB * 1024 ** 2) throw new Error('图片不能为空且不能超过 ' + config.maxMB + ' MB')
  const data = jsonResult(await send(config.path, { [config.field]: await read(file) }))
  const url = data?.[config.result]
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('上传未返回有效图片地址')
  return url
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
