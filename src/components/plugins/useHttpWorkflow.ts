import { computed, onUnmounted, ref, watch } from 'vue'
import type { HttpForm } from '../../../shared/plugin-http'
import { historyKey, mergeHistory, jsonResult, pollTask, uploadImage, type TaskEntry } from '@/lib/http-workflow'

type RequestResult = Awaited<ReturnType<typeof window.api.plugin.httpSend>>
export type FormAction = { entry: TaskEntry } | { history: true } | { upload: string; file: File }

export function useHttpWorkflow(context: () => {
  pluginId: string; page: string; route: string; routes: string[]; form?: HttpForm; authorization: string
}) {
  const history = ref<TaskEntry[]>([])
  const key = computed(() => {
    const { pluginId, page, route, form } = context()
    return form?.history ? historyKey(pluginId, route, page) : ''
  })
  function read() {
    try {
      const rows = JSON.parse(localStorage.getItem(key.value) || '[]')
      return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string') as TaskEntry[] : []
    } catch { return [] }
  }
  function sync() { history.value = key.value ? read() : [] }
  function forget(id: string) {
    history.value = history.value.filter(item => item.id !== id)
    try { localStorage.setItem(key.value, JSON.stringify(read().filter(item => item.id !== id))) } catch { /* 仅影响本窗口 */ }
  }
  watch(key, sync, { immediate: true, flush: 'sync' })
  window.addEventListener('storage', sync)
  const progress = ref<{ id: string; status: string; percent?: number; count?: number }>()
  const uploading = ref('')
  const seconds = ref(0)
  let controller: AbortController | undefined
  function stop() { controller?.abort() }
  function clear() {
    stop()
    progress.value = undefined
    uploading.value = ''
  }
  onUnmounted(() => { stop(); window.removeEventListener('storage', sync) })

  function begin() {
    const { pluginId, page, routes, form, authorization } = context()
    controller = new AbortController()
    const { signal } = controller
    const headers: Record<string, string> = {}
    if (page) headers['x-session-page'] = page
    if (authorization) headers.Authorization = authorization
    function requireRoute(route: string) {
      if (!routes.includes(route)) throw new Error('表单引用了未注册的接口 ' + route)
    }
    async function get(path: string) {
      signal.throwIfAborted()
      const result = await window.api.plugin.httpSend({ pluginId, method: 'GET', path, headers, body: '' })
      signal.throwIfAborted()
      return result
    }
    async function upload(name: string, file: File) {
      const config = form?.uploads?.[name]
      if (!config) throw new Error('未配置上传接口')
      requireRoute('POST ' + config.path)
      uploading.value = name
      try {
        const url = await uploadImage(config, file, (path, body) => {
          signal.throwIfAborted()
          return window.api.plugin.httpSend({ pluginId, method: 'POST', path,
            headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        })
        signal.throwIfAborted()
        return url
      } finally { uploading.value = '' }
    }
    async function recent() {
      const config = form?.history
      if (!config?.path) throw new Error('未配置历史接口')
      requireRoute('GET ' + config.path)
      return get(config.path + '?limit=' + config.limit)
    }
    function checkTask() {
      if (form?.task) requireRoute('GET ' + form.task.path)
    }
    async function follow(entry: TaskEntry, resume: boolean) {
      const task = form?.task
      if (!task) throw new Error('未配置任务接口')
      checkTask()
      function update(status: string, percent?: number) {
        const changed = status !== progress.value?.status
        progress.value = { id: entry.id, status, percent, count: entry.count }
        if (changed && key.value && form?.history) {
          history.value = mergeHistory(read(), { ...entry, status }, form.history.limit)
          try { localStorage.setItem(key.value, JSON.stringify(history.value)) } catch { /* 存储不可用时仍允许查询 */ }
        }
      }
      update(entry.status)
      const start = Date.now()
      seconds.value = 0
      const ticker = setInterval(() => { seconds.value = Math.floor((Date.now() - start) / 1000) }, 1000)
      try {
        return await pollTask(task, entry.id, get, update, signal, resume)
      } finally { clearInterval(ticker) }
    }
    async function submitted(result: RequestResult, inputs: Record<string, unknown>) {
      const task = form?.task
      if (!task || result.status >= 400) return result
      const data = jsonResult(result)
      const id = data?.[task.id ?? 'id']
      if (id == null || !String(id)) throw new Error('提交成功但没有返回任务编号')
      const count = task.countField ? Number(inputs[task.countField]) : undefined
      const title = form.history?.titleField ? String(inputs[form.history.titleField] ?? '').slice(0, 80) : undefined
      return follow({ id: String(id), time: Date.now(), status: data[task.status ?? 'status'] || 'submitted',
        title, count: count || undefined }, false)
    }
    return { upload, recent, checkTask, follow, submitted, signal }
  }
  return { history, progress, uploading, seconds, forget, begin, clear, stop }
}
