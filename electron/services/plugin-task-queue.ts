import type { HttpForm, TaskScope, TaskEntry } from '../../shared/plugin-http'
import { jsonResult, pollTask } from '../../shared/http-task'

type Reply = { status: number; text: string; headers?: Record<string, string> }
type Job = { entry: TaskEntry; controller: AbortController; body?: string; result?: Reply }
type Send = (scope: TaskScope, path: string, body: string | undefined, signal: AbortSignal) => Promise<Reply>

// 每个插件、接口、账号各自排队。任务生命周期与调试窗口分离。
export function createTaskQueue(send: Send, changed: (scope: TaskScope) => void) {
  const queues = new Map<string, Job[]>()
  const key = (s: TaskScope) => JSON.stringify([s.pluginId, s.route, s.page])
  const jobs = (scope: TaskScope) => queues.get(key(scope)) ?? []
  const find = (scope: TaskScope, id: string) => jobs(scope).find(j => j.entry.id === id)
  let serial = 0

  function pump(scope: TaskScope, form: HttpForm) {
    const list = jobs(scope)
    const limit = Math.max(1, Math.min(8, form.task!.concurrency ?? 1))
    let free = limit - list.filter(j => j.entry.active && j.body === undefined).length
    for (const job of list) {
      if (free <= 0) break
      if (job.entry.active && job.body !== undefined) {
        free--
        void execute(scope, form, job)
      }
    }
  }

  async function execute(scope: TaskScope, form: HttpForm, job: Job) {
    const task = form.task!
    const { entry, controller: { signal }, body } = job
    job.body = undefined
    entry.status = 'submitting'
    try {
      const reply = await send(scope, scope.route.split(' ')[1], body, signal)
      signal.throwIfAborted()
      const data = jsonResult(reply)
      const remoteId = data?.[task.id ?? 'id']
      if (remoteId == null || !String(remoteId)) throw new Error('未返回任务编号')
      entry.remoteId = String(remoteId)
      entry.status = data[task.status ?? 'status'] || 'submitted'
      changed(scope)
      const result = await pollTask(task, entry.remoteId, path => send(scope, path, undefined, signal),
        (status, percent) => {
          if (status === entry.status && percent === entry.percent) return
          entry.status = status
          entry.percent = percent
          changed(scope)
        }, signal)
      if (result.text.length <= 256 * 1024) job.result = result
    } catch (error) {
      entry.status = signal.aborted ? 'stopped' : 'failed'
      if (!signal.aborted) entry.error = error instanceof Error ? error.message.slice(0, 200) : '任务失败'
    } finally {
      entry.active = false
      const list = jobs(scope)
      const finished = list.filter(j => !j.entry.active)
      for (const old of finished.slice(0, Math.max(0, finished.length - (form.history?.limit ?? 20)))) {
        list.splice(list.indexOf(old), 1)
      }
      pump(scope, form)
      changed(scope)
    }
  }

  return {
    add(scope: TaskScope, form: HttpForm, body: string) {
      const input = JSON.parse(body)
      const history = form.history
      const params = Object.fromEntries((history?.reuse ?? []).filter(name =>
        Object.hasOwn(input, name) && !/authorization|token|password|cookie|secret|api[_-]?key/i.test(name)
      ).map(name => [name, input[name]]))
      const entry: TaskEntry = {
        id: 'local-' + Date.now() + '-' + ++serial, time: Date.now(), active: true, status: 'queued',
        title: history?.titleField ? String(input[history.titleField] || '').slice(0, 80) : undefined,
        count: form.task?.countField ? Number(input[form.task.countField]) || undefined : undefined,
        params
      }
      const list = jobs(scope)
      list.push({ entry, body, controller: new AbortController() })
      queues.set(key(scope), list)
      pump(scope, form)
      changed(scope)
      return entry.id
    },
    list: (scope: TaskScope) => jobs(scope).map(j => j.entry).reverse(),
    result: (scope: TaskScope, id: string) => find(scope, id)?.result,
    stop(scope: TaskScope, id: string) {
      const job = find(scope, id)
      if (!job?.entry.active) return
      if (job.body !== undefined) {
        job.body = undefined
        job.entry.active = false
        job.entry.status = 'cancelled'
        changed(scope)
      } else job.controller.abort()
    },
    forget(scope: TaskScope, id: string) {
      const list = jobs(scope)
      const i = list.findIndex(j => !j.entry.active && j.entry.id === id)
      if (i >= 0) { list.splice(i, 1); changed(scope) }
    }
  }
}
