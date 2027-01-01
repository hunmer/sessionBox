import { computed, onUnmounted, ref, watch } from 'vue'
import type { HttpForm, TaskEntry, TaskScope } from '../../../shared/plugin-http'
import { jsonResult, pollTask } from '../../../shared/http-task'
import { historyKey, mergeHistory, uploadImage } from '@/lib/http-workflow'

type RequestResult = Awaited<ReturnType<typeof window.api.plugin.httpSend>>
export type FormAction = { entry: TaskEntry } | { history: true } | { upload: string; files: File[] }

export function useHttpWorkflow(context: () => {
  pluginId: string; page: string; route: string; routes: string[]; form?: HttpForm; authorization: string
}) {
  const history = ref<TaskEntry[]>([])
  const key = computed(() => {
    const { pluginId, page, route, form } = context()
    return form?.history || form?.task?.concurrency ? historyKey(pluginId, route, page) : ''
  })
  function read() {
    try {
      const rows = JSON.parse(localStorage.getItem(key.value) || '[]')
      return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string') as TaskEntry[] : []
    } catch { return [] }
  }
  const tasks = window.api.plugin.httpTasks
  const focus = ref('')
  const focused = computed(() => history.value.find(entry => entry.id === focus.value))
  const result = ref<RequestResult>()
  const queueError = ref('')
  const scope = computed(() => {
    const { pluginId, route, page } = context()
    return { pluginId, route, page }
  })
  let revision = 0
  function persist(rows: TaskEntry[]) {
    history.value = rows
    try { localStorage.setItem(key.value, JSON.stringify(rows)) } catch { /* 保留内存中的任务 */ }
  }
  async function sync(initial = false) {
    const seq = ++revision
    const form = context().form
    if (!form?.task?.concurrency) {
      history.value = key.value ? read() : []
      return
    }
    try {
      const { entries } = await tasks(scope.value, { type: 'list' })
      if (seq !== revision) return
      const ids = new Set(entries.map(item => item.id))
      const older = read().filter(item => !ids.has(item.id)).map(item =>
        item.active ? { ...item, status: 'stopped', active: false } : item)
      const all = [...entries, ...older]
      const active = all.filter(item => item.active)
      const finished = all.filter(item => !item.active).slice(0, form.history?.limit ?? 20)
      const rows = [...active, ...finished]
      if (form.history) persist(rows)
      else history.value = rows
      if (initial && entries.length && !focus.value) focus.value = entries[0].id
    } catch (error) {
      if (seq === revision) queueError.value = String(error)
    }
  }
  watch(key, () => {
    history.value = []
    focus.value = queueError.value = ''
    void sync(true)
  }, { immediate: true })
  const unsubscribe = window.api.on('plugin-http-tasks', value => {
    const target = value as TaskScope
    if (key.value === historyKey(target.pluginId, target.route, target.page)) void sync()
  })
  watch([key, focus, () => focused.value?.active], async (_, __, cleanup) => {
    result.value = undefined
    const entry = focused.value
    if (!entry || entry.active || !context().form?.task?.success.includes(entry.status)) return
    let stale = false
    cleanup(() => { stale = true })
    try {
      const reply = await tasks(scope.value, { type: 'result', id: entry.id })
      if (!stale) result.value = reply.result
    } catch (error) { if (!stale) queueError.value = String(error) }
  })
  function onStorage(e: StorageEvent) {
    if (e.key === key.value && !context().form?.task?.concurrency) history.value = read()
  }
  window.addEventListener('storage', onStorage)
  async function forget(id: string) {
    const previous = key.value
    persist(history.value.filter(item => item.id !== id))
    if (context().form?.task?.concurrency) {
      await tasks(scope.value, { type: 'forget', id })
      if (previous === key.value) void sync()
    }
  }
  async function stopTask(id: string) {
    await tasks(scope.value, { type: 'stop', id })
  }
  const progress = ref<{ id: string; status: string; percent?: number; count?: number }>()
  const uploading = ref('')
  const seconds = ref(0)
  let controller: AbortController | undefined
  function stop() { controller?.abort() }
  function clear() {
    stop()
    focus.value = queueError.value = ''
    progress.value = undefined
    uploading.value = ''
  }
  onUnmounted(() => { stop(); revision++; unsubscribe(); window.removeEventListener('storage', onStorage) })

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
        return await pollTask(task, entry.remoteId || entry.id, get, update, signal, resume)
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
    async function enqueue(body: string) {
      const { id } = await tasks(scope.value, { type: 'add', body })
      if (signal.aborted || !id) return
      focus.value = id
      await sync()
    }
    return { upload, recent, checkTask, follow, submitted, enqueue, signal }
  }
  return { history, progress, uploading, seconds, forget, begin, clear, stop, focus, focused, stopTask, result, queueError }
}
