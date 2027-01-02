<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { HttpGuideAction, PluginAccountState, HttpParam, RouteInfo, TaskEntry } from '../../../shared/plugin-http'
import { linkedValues, visible } from '@/lib/http-workflow'
import { useHttpWorkflow, type FormAction } from './useHttpWorkflow'
import HttpImageField from './HttpImageField.vue'
import HttpResponse from './HttpResponse.vue'
import HttpAccountDetails from './HttpAccountDetails.vue'
import PluginAccount from './PluginAccount.vue'
import HttpSelect from './HttpSelect.vue'
import HttpField from './HttpField.vue'
import { buildRequest, debugValues, initialValues, locationOf, rememberResult, sampleReference } from '@/lib/http-form'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ChevronDown, Copy, Download, RefreshCw, Send, Sparkles } from 'lucide-vue-next'

const api = window.api.plugin
const plugins = ref<Awaited<ReturnType<typeof api.httpList>>>([])
const id = ref(new URLSearchParams(location.search).get('pluginId') || '')
const plugin = computed(() => plugins.value.find(item => item.pluginId === id.value))
const method = ref('GET')
const path = ref('/')
const headers = ref('{}')
const body = ref('')
const canSendBody = computed(() => !['GET', 'HEAD'].includes(method.value))
const pending = ref(false)
const error = ref('')
const response = ref<Awaited<ReturnType<typeof api.httpSend>>>()
const elapsed = ref(0)
const accountRevision = ref(0)
const optionsRevision = ref(0)
const accountPicker = ref<InstanceType<typeof PluginAccount>>()
const refreshing = ref(false)
const exporting = ref(false)
const notice = ref('')
let noticeTimer: ReturnType<typeof setTimeout>

async function exportGuide(action: HttpGuideAction) {
  if (!plugin.value || exporting.value) return
  exporting.value = true
  notice.value = ''
  clearTimeout(noticeTimer)
  try {
    const destination = await api.httpGuide(id.value, action)
    if (action === 'link') notice.value = 'OpenAPI 地址已复制：' + destination
    else if (action === 'prompt') notice.value = '已复制含在线文档地址的提示词。'
    else notice.value = 'Markdown 和 OpenAPI JSON 已保存到下载目录。'
  } catch (e) {
    notice.value = '接入 AI 失败，' + String(e).split('Error: ').pop()
  } finally {
    exporting.value = false
    noticeTimer = setTimeout(() => { notice.value = '' }, 8000)
  }
}

async function refreshAll() {
  if (refreshing.value) return
  refreshing.value = true
  const previous = account.value
  try {
    await Promise.all([refresh(), accountPicker.value?.refresh()])
    // 账号变化时子组件会自动查询。账号不变时也要重新读取积分和动态选项。
    if (account.value === previous) {
      accountRevision.value++
      optionsRevision.value++
    }
  } finally { refreshing.value = false }
}
const stream = ref('')
const custom = ref(false)
const requestId = ref(0)
let buffer = ''
let frame = 0
function clearResponse() {
  workflow.clear()
  requestId.value++
  response.value = undefined
  stream.value = buffer = ''
  cancelAnimationFrame(frame)
  frame = 0
}

function format(text: string) {
  try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
}

const selected = ref('')
const pageTools = computed((): Record<string, RouteInfo> => {
  const site = plugin.value?.pageSite
  if (!site) return {}
  return {
    'GET /cookies': { description: '查看站点 Cookie', params: [] },
    'POST /open': { description: '打开站点页面', params: [{ name: 'url', type: 'string', required: true, default: 'https://' + site + '/chat/' }] },
    'POST /execute': { description: '执行页面脚本', params: [{ name: 'code', type: 'string', required: true, default: 'document.title' }] }
  }
})
const pageTool = ref(false)
const info = computed(() => pageTool.value ? pageTools.value[selected.value] : plugin.value?.metadata[selected.value])
const forms = computed(() => plugin.value?.routes.filter(route => plugin.value?.metadata[route]?.form) || [])
const form = computed(() => custom.value ? info.value?.form : undefined)
const fields = computed(() => info.value?.params || [])
const groups = computed(() => form.value?.groups.map(group => ({
  ...group, indices: group.fields.map(name => fields.value.findIndex(f => f.name === name)).filter(i => i >= 0)
})))
const values = ref<any[]>([])
let recent: Record<string, string> = {}
const current = ref<PluginAccountState | null>()
const account = computed(() => current.value?.value || values.value[fields.value.findIndex(f => f.options?.source === 'pages')] || '')
function managed(field: HttpParam) {
  return !!current.value && (current.value.tab ? field.name === 'tabId' : field.options?.source === 'pages')
}
const requestValues = computed(() => {
  const input = form.value ? linkedValues(form.value, fields.value, values.value) : values.value
  return fields.value.map((field, i) => managed(field) ? account.value : input[i])
})
function changeAccount(state: PluginAccountState | null) {
  if (current.value?.value !== state?.value) {
    if (current.value !== undefined) {
      const previous = new Set(Object.values(recent))
      recent = {}
      const defaults = debugValues(fields.value, selected.value)
      values.value = values.value.map((value, i) => previous.has(value) && sampleReference(fields.value[i].name, defaults[i]) ? defaults[i] : value)
    }
    if (pending.value) void api.httpCancel()
    clearResponse()
    sentPath.value = ''
    error.value = ''
  }
  current.value = state
}
const authorization = computed(() => values.value[fields.value.findIndex(f => f.name.toLowerCase() === 'authorization')] || '')
const workflow = useHttpWorkflow(() => ({
  pluginId: id.value, route: selected.value, page: account.value, form: form.value,
  routes: plugin.value?.routes || [], authorization: authorization.value
}))
const { history, progress, uploading, seconds, focus, focused, result: taskResult, queueError } = workflow
const activeCount = computed(() => history.value.filter(row => row.active).length)
function reuse(entry: TaskEntry) {
  if (!entry.params || !form.value?.history?.reuse) return
  const next = initialValues(fields.value)
  fields.value.forEach((field, i) => {
    if (managed(field) || !form.value?.history?.reuse?.includes(field.name)) next[i] = values.value[i]
    else if (Object.hasOwn(entry.params!, field.name)) next[i] = JSON.parse(JSON.stringify(entry.params![field.name]))
  })
  values.value = next
  revision.value++
  error.value = ''
}
function inspect(entry: TaskEntry) {
  if (entry.active || entry.id.startsWith('local-') && !entry.remoteId) {
    clearResponse()
    error.value = ''
    focus.value = entry.id
  } else void run({ entry })
}
const statusNames: Record<string, string> = {
  submitting: '提交中', stopped: '已停止', submitted: '已提交', queued: '排队中', pending: '等待中', running: '生成中', processing: '处理中',
  completed: '已完成', failed: '失败', error: '失败', cancelled: '已取消'
}
function cancel() {
  workflow.stop()
  void api.httpCancel()
}
const formMode = ref(false)
const revision = ref(0)
const sentPath = ref('')

function reset(example = false) {
  const next = debugValues(fields.value, selected.value, recent, example)
  if (example) fields.value.forEach((field, i) => {
    if (field.options || field.name.toLowerCase() === 'authorization') next[i] = values.value[i]
  })
  values.value = next
  revision.value++
  sentPath.value = ''
  error.value = ''
}

function select(route = '', business = false, tool = false) {
  if (route && route === selected.value && !tool && !pageTool.value && formMode.value && info.value?.form) {
    custom.value = business
    return
  }
  custom.value = business
  pageTool.value = tool
  selected.value = route
  const [verb, endpoint] = (route || 'GET /').split(' ')
  method.value = verb
  path.value = endpoint
  formMode.value = !!info.value
  reset()
  body.value = canSendBody.value ? '{}' : ''
  headers.value = canSendBody.value ? format('{"Content-Type":"application/json"}') : '{}'
  clearResponse()
  error.value = ''
}

async function toggleMode() {
  if (formMode.value) {
    try {
      const request = await buildRequest(method.value, path.value, fields.value, requestValues.value)
      if (typeof request.body === 'string') {
        path.value = request.path
        headers.value = JSON.stringify(request.headers, null, 2)
        body.value = format(request.body)
      }
    } catch { /* 参数未填完时仍可打开原始编辑器 */ }
  } else {
    ;[method.value, path.value] = selected.value.split(' ')
  }
  error.value = ''
  sentPath.value = ''
  formMode.value = !formMode.value
}

function switchPlugin() {
  recent = {}
  selected.value = ''
  current.value = undefined
  select(forms.value[0] || plugin.value?.routes[0], !!forms.value.length)
}

async function refresh() {
  try {
    const list = await api.httpList()
    const previous = plugin.value
    const previousFields = fields.value
    plugins.value = list
    if (!id.value) id.value = plugins.value[0]?.pluginId || ''
    if (plugin.value && (!previous || (!pageTool.value && selected.value && !plugin.value.routes.includes(selected.value)))) {
      switchPlugin()
    } else if (plugin.value && previous && selected.value && !pageTool.value) {
      // 路由更新可能改变字段顺序，按位置和名称恢复原值，新增字段使用默认值。
      const key = (field: HttpParam) => locationOf(method.value, field) + ':' + field.name
      if (previousFields.length !== fields.value.length || fields.value.some((field, i) => key(field) !== key(previousFields[i]))) {
        const saved = new Map(previousFields.map((field, i) => [key(field), values.value[i]]))
        const defaults = debugValues(fields.value, selected.value, recent)
        values.value = fields.value.map((field, i) => saved.has(key(field)) ? saved.get(key(field)) : defaults[i])
      }
    }
  } catch (e) { error.value = String(e) }
}

function send() { return run() }
async function run(action?: FormAction) {
  if (pending.value || current.value === undefined || current.value?.error) return
  error.value = ''
  clearResponse()
  const seq = requestId.value
  const active = current.value
  const session = workflow.begin()
  const start = performance.now()
  try {
    pending.value = true
    if (action) {
      if ('upload' in action) {
        const index = fields.value.findIndex(f => f.name === action.upload)
        const multi = fields.value[index]?.type === 'array'
        const limit = form.value?.uploads?.[action.upload]?.maxFiles ?? 1
        if (action.files.length + (multi ? values.value[index].length : 0) > limit) throw new Error('最多上传 ' + limit + ' 张图片')
        for (const file of action.files) {
          const url = await session.upload(action.upload, file)
          if (seq !== requestId.value || index < 0) return
          if (multi) values.value[index].push(url)
          else values.value[index] = url
        }
      } else {
        const result = 'entry' in action
          ? await session.follow(action.entry, true)
          : await session.recent()
        if (seq === requestId.value) response.value = result
      }
      return
    }
    session.checkTask()
    const request = formMode.value
      ? await buildRequest(method.value, path.value, fields.value, requestValues.value)
      : { path: path.value, headers: JSON.parse(headers.value || '{}'), body: body.value }
    const h = request.headers
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.values(h).some(v => typeof v !== 'string')) {
      throw new Error('请求头请使用 JSON 字符串键值对')
    }
    const pluginId = id.value
    const verb = method.value
    if (seq !== requestId.value) return
    session.signal.throwIfAborted()
    if (active?.value && !pageTool.value) {
      if (!active.tab) h['x-session-page'] = active.value
      if (!formMode.value) {
        const field = fields.value.find(managed)
        if (field && locationOf(verb, field) === 'query') {
          const url = new URL(request.path, 'http://localhost')
          url.searchParams.set(field.name, active.value)
          request.path = url.pathname + url.search
        } else if (field && locationOf(verb, field) === 'body' && typeof request.body === 'string') {
          request.body = JSON.stringify({ ...JSON.parse(request.body || '{}'), [field.name]: active.value })
        }
      }
      if (plugin.value?.routes.includes('POST /v1/sessionbox/page') && request.path.startsWith('/v1/') &&
          !['/v1/models', '/v1/sessionbox/page'].includes(request.path)) {
        const result = await api.httpSend({ pluginId, method: 'POST', path: '/v1/sessionbox/page',
          headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ page_id: active.value }) })
        if (result.status >= 400) throw new Error('切换账号失败 ' + result.text)
      }
    }
    if (seq !== requestId.value) return
    session.signal.throwIfAborted()
    sentPath.value = request.path
    const pageAction = pageTool.value ? { page: active?.value || '', action: path.value.slice(1) } : undefined
    if (form.value?.task?.concurrency) {
      if (typeof request.body !== 'string') throw new Error('后台任务需要 JSON 请求体')
      await session.enqueue(request.body)
      return
    }
    const result = await api.httpSend({ pluginId, method: verb, requestId: seq, pageAction, ...request })
    if (seq !== requestId.value) return
    session.signal.throwIfAborted()
    const final = form.value?.task
      ? await session.submitted(result, Object.fromEntries(fields.value.map((field, i) => [field.name, requestValues.value[i]])))
      : result
    if (seq !== requestId.value) return
    response.value = final
    if (final.status < 400 && !pageAction && final.text) {
      try { rememberResult(recent, selected.value, JSON.parse(final.text)) } catch { /* 非 JSON 响应 */ }
    }
    if (final.status < 400 && verb === 'POST' && !pageAction) accountRevision.value++
  } catch (e) {
    if (seq !== requestId.value) return
    error.value = session.signal.aborted || String(e).includes('AbortError')
      ? progress.value ? '已停止查询，远端任务可能仍在运行，可从历史继续查看。' : '已取消请求'
      : e instanceof Error ? e.message : String(e)
  } finally {
    elapsed.value = Math.round(performance.now() - start)
    pending.value = false
  }
}

const stopStream = window.api.on('plugin-http-stream', (seq, part) => {
  if (seq !== requestId.value || !pending.value || typeof part !== 'string') return
  buffer += part
  if (!frame) frame = requestAnimationFrame(() => {
    stream.value = buffer
    frame = 0
  })
})
let unsubscribe: (() => void) | undefined
onMounted(() => {
  document.title = '插件 HTTP 调试 · SessionBox'
  void refresh()
  unsubscribe = window.api.on('plugin-http-changed', refresh)
})
onUnmounted(() => { unsubscribe?.(); stopStream(); clearTimeout(noticeTimer); cancelAnimationFrame(frame) })
</script>

<template>
  <main class="flex flex-col h-screen bg-background text-foreground text-sm">
    <header class="flex flex-wrap items-center gap-3 border-b px-5 py-3">
      <select v-model="id" aria-label="插件" :disabled="pending || refreshing || exporting || !plugins.length" @change="switchPlugin">
        <option v-if="id && !plugin" :value="id">{{ id }}（未注册）</option>
        <option v-for="item in plugins" :key="item.pluginId" :value="item.pluginId">{{ item.pluginId }}</option>
      </select>
      <PluginAccount v-if="plugin" ref="accountPicker" :key="id" :plugin-id="id" hide-refresh
        :disabled="pending || refreshing" @change="changeAccount" />
      <div class="ml-auto flex shrink-0 items-center gap-3">
        <Button variant="ghost" size="sm" :disabled="pending || refreshing" @click="refreshAll"
          title="刷新账号、积分、模型和接口列表">
          <RefreshCw class="size-4" :class="{ 'animate-spin': refreshing }" />刷新
        </Button>
        <Button v-if="plugin" variant="ghost" size="sm" @click="api.openLog(id)">查看日志</Button>
        <DropdownMenu v-if="plugin">
          <DropdownMenuTrigger as-child>
            <Button size="sm" :disabled="exporting || !plugin.routes.length">
              <Sparkles class="size-4" />接入 AI<ChevronDown class="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem @select="exportGuide('prompt')"><Copy class="size-4" />复制提示词</DropdownMenuItem>
            <DropdownMenuItem @select="exportGuide('download')"><Download class="size-4" />下载文档</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
    <p v-if="notice" role="status" class="border-b bg-muted/30 px-5 py-2 text-xs break-all select-text">{{ notice }}</p>
    <HttpAccountDetails v-if="plugin?.routes.includes('GET /v1/sessionbox/account') && current?.value && !current.error"
      :plugin-id="id" :page="current.value" :revision="accountRevision" />
    <div v-if="!plugin" class="m-auto text-muted-foreground">{{ error || '当前插件暂无 HTTP 路由，请启用插件或选择其他插件。' }}</div>
    <div v-else class="flex flex-1 min-h-0">
      <aside class="w-56 shrink-0 border-r p-3 overflow-auto bg-muted/30">
        <button v-for="route in forms" :key="'form-' + route" :disabled="pending" @click="select(route, true)"
          class="block w-full rounded-md p-2 text-left font-medium hover:bg-muted" :class="{ 'bg-accent': custom && route === selected }">
          {{ plugin.metadata[route].form?.title }}
        </button>
        <div v-if="form?.history || form?.task?.concurrency" class="border-b py-2 text-xs">
          <div class="flex items-center justify-between p-2">
            <span class="font-medium">{{ activeCount ? '进行中 ' + activeCount : '结果历史' }}</span>
            <button v-if="form.history?.path" class="text-primary" :disabled="pending" @click="run({ history: true })">站点作品</button>
          </div>
          <div class="max-h-52 overflow-auto">
            <div v-for="entry in history" :key="entry.id" class="border-b last:border-0 pb-1">
              <button :disabled="pending" :title="entry.remoteId || entry.id"
                class="w-full p-2 text-left rounded-md hover:bg-muted" :class="{ 'bg-accent': progress?.id === entry.id || focus === entry.id }"
                @click="inspect(entry)">
                <span class="block truncate">{{ entry.title || entry.id }}</span>
                <span class="flex justify-between text-muted-foreground mt-1">
                  <span>{{ statusNames[entry.status] || entry.status }} {{ entry.percent != null ? entry.percent + '%' : '' }}</span>
                  {{ new Date(entry.time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}
                </span>
              </button>
              <div class="flex justify-between px-2 text-xs">
                <button v-if="entry.params" class="text-primary" :disabled="pending" @click="reuse(entry)">复用参数</button>
                <button v-if="entry.active" @click="workflow.stopTask(entry.id)">{{ entry.status === 'queued' ? '取消排队' : '停止跟踪' }}</button>
                <button v-else class="text-muted-foreground" :disabled="pending" title="移除本地记录" @click="workflow.forget(entry.id)">移除</button>
              </div>
            </div>
            <p v-if="!history.length" class="p-2 text-muted-foreground">暂无本地任务</p>
          </div>
        </div>
        <template v-if="plugin.pageSite">
          <h2 class="p-2 text-xs text-muted-foreground">SessionBox 页面操作</h2>
          <button v-for="(tool, route) in pageTools" :key="route" :disabled="pending" class="block w-full p-2 text-left hover:bg-muted"
            :class="{ 'bg-accent': pageTool && route === selected }" @click="select(route, false, true)">{{ tool.description }}</button>
        </template>
        <div class="flex items-center justify-between px-2 py-2 text-xs">
          <h2 class="text-muted-foreground">已注册路由</h2>
          <button v-if="plugin.routes.length" class="text-primary hover:underline" :disabled="exporting"
            title="仅复制当前插件的 OpenAPI JSON 导入地址" @click="exportGuide('link')">复制 OpenAPI 地址</button>
        </div>
        <button v-for="route in plugin.routes" :key="route" :disabled="pending"
          class="block w-full rounded-md px-2 py-2 text-left hover:bg-muted"
          :class="{ 'bg-accent': !custom && !pageTool && route === selected }" @click="select(route)">
          <strong class="text-xs" :class="route.startsWith('GET') ? 'text-emerald-600' : 'text-blue-500'">{{ route.split(' ')[0] }}</strong>
          <span class="ml-2 text-xs">{{ plugin.metadata[route]?.description }}</span>
          <span class="block font-mono text-xs break-all text-muted-foreground">{{ route.split(' ')[1] }}</span>
        </button>
        <button class="mt-2 p-2 text-xs text-muted-foreground hover:underline" :disabled="pending" @click="select()">＋ 自定义请求</button>
      </aside>
      <section class="flex flex-col gap-3 p-5 min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <template v-if="form || pageTool">
            <strong class="flex-1 text-base">{{ form?.title || info?.description }}</strong>
            <Button v-if="form?.workbenchLabel" variant="outline" @click="api.openDefault(id, true)">{{ form.workbenchLabel }} ↗</Button>
          </template>
          <template v-else>
            <select v-model="method" :disabled="pending || formMode" aria-label="请求方法">
              <option v-for="verb in ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']" :key="verb">{{ verb }}</option>
            </select>
            <input v-model="path" :readonly="formMode" class="flex-1 min-w-0 font-mono" aria-label="接口路径" placeholder="/path?key=value" :disabled="pending" @keydown.enter="send" />
          </template>
          <Button v-if="pending" variant="secondary" @click="cancel">{{ progress ? '停止查询' : '取消' }}</Button>
          <Button v-else :disabled="current === undefined || !!current?.error || (pageTool && !current?.value)" @click="send"><Send class="size-4" />{{ form?.submit || '发送' }}</Button>
        </div>
        <div v-if="!form && !pageTool" class="font-mono text-xs text-muted-foreground truncate select-text">{{ plugin.base }}{{ formMode && sentPath || path }}</div>
        <div v-if="info" class="flex items-center gap-3 text-xs">
          <strong v-if="!form && !pageTool" class="text-sm">{{ info.description || '请求参数' }}</strong>
          <div class="flex-1" />
          <span v-if="form?.task?.concurrency" class="text-muted-foreground">后台执行 · 最多 {{ form.task.concurrency }} 项并行</span>
          <button v-if="formMode && fields.length" :disabled="pending" @click="reset()">恢复默认</button>
          <button v-if="formMode && fields.some(f => f.example != null)" class="text-primary" :disabled="pending" @click="reset(true)">填入示例</button>
          <Button v-if="form" variant="outline" size="sm" :disabled="pending" @click="custom = false">查看接口参数</Button>
          <Button v-else-if="!pageTool" variant="outline" size="sm" :disabled="pending" @click="toggleMode">{{ formMode ? '原始请求' : '参数表单' }}</Button>
        </div>
        <fieldset v-if="form && current !== undefined" :key="'form-' + revision" :disabled="pending" class="max-h-[55%] overflow-auto shrink-0 rounded-lg border divide-y">
          <details v-for="group in groups" :key="group.title" :open="!group.collapsed" class="px-4 py-2">
            <summary class="cursor-pointer font-medium">{{ group.title }}</summary>
            <div class="grid grid-cols-2 lg:grid-cols-3 gap-3 py-3 text-xs">
              <div v-for="i in group.indices" v-show="!managed(fields[i]) && visible(form, fields[i].name, fields, values)" :key="i"
                :class="{ 'col-span-full': fields[i].name === 'prompt' }" class="min-w-0 space-y-1">
                <div>{{ fields[i].description || fields[i].name }}{{ fields[i].required ? ' *' : '' }}</div>
                <HttpImageField v-if="form.uploads?.[fields[i].name]" v-model="values[i]" :config="form.uploads[fields[i].name]"
                  :name="fields[i].name" :busy="pending" :uploading="uploading === fields[i].name"
                  @upload="run({ upload: fields[i].name, files: $event })" />
                <HttpSelect v-else-if="fields[i].options && !managed(fields[i])" v-model="values[i]" :plugin-id="id" :route="selected"
                  :field="fields[i]" :page="account" :authorization="authorization" :revision="optionsRevision" />
                <HttpField v-else-if="!managed(fields[i])" v-model="values[i]" :name="fields[i].name" :field="fields[i]" />
              </div>
            </div>
          </details>
        </fieldset>
        <fieldset v-else-if="formMode && current !== undefined" :key="revision" :disabled="pending" class="min-w-0 max-h-[42%] shrink-0 overflow-auto rounded-lg border text-xs divide-y"
          @input="sentPath = ''">
          <div v-if="fields.every(managed)" class="p-3 text-muted-foreground">此接口无需填写参数</div>
          <div v-for="(field, i) in fields" v-show="!managed(field)" :key="i" class="grid grid-cols-[minmax(138px,32%)_1fr] items-center gap-4 px-3 py-2">
            <div>
              <span class="font-medium">{{ field.description || field.name }}</span>
              <span v-if="field.required || field.in === 'path'" class="text-destructive"> *</span>
              <div class="font-mono text-[11px] text-muted-foreground break-all">{{ field.name }} · {{ locationOf(method, field) }} · {{ field.type }}</div>
            </div>
            <div class="min-w-0">
              <HttpSelect v-if="field.options && !managed(field)" v-model="values[i]" :plugin-id="id" :route="selected" :field="field"
                :page="field.options.source === 'route' ? account : undefined" :authorization="authorization" :revision="optionsRevision" />
              <HttpField v-else-if="!managed(field)" v-model="values[i]" :name="field.name" :field="field" />
              <p v-if="sampleReference(field.name, values[i])" class="mt-1 text-[11px] text-muted-foreground">
                当前是示例值。请先查询列表、上传文件或创建任务，再切回此接口，或填入真实值。
              </p>
              <p v-if="field.name === 'cookies' && values[i] === 'sessionbox_debug=1'" class="mt-1 text-[11px] text-muted-foreground">
                发送后会写入测试 Cookie 并刷新页面。该值不含登录信息。
              </p>
              <div v-if="field.default != null || field.min != null || field.max != null" class="mt-1 flex gap-3 text-[11px] text-muted-foreground">
                <span v-if="field.default != null">默认 {{ Array.isArray(field.default) ? field.default.join('、') : field.default }}</span>
                <span v-if="field.min != null">最小 {{ field.min }}</span>
                <span v-if="field.max != null">最大 {{ field.max }}</span>
              </div>
            </div>
          </div>
        </fieldset>
        <div v-else-if="!formMode" class="flex gap-3 h-1/3">
          <label>请求头 · JSON<textarea v-model="headers" :disabled="pending" spellcheck="false" /></label>
          <label v-if="canSendBody">请求体<textarea v-model="body" :disabled="pending" spellcheck="false" /></label>
        </div>
        <div v-if="progress" class="flex items-center gap-3 text-xs" role="status">
          <strong>{{ statusNames[progress.status] || progress.status }}</strong>
          <span v-if="pending" class="tabular-nums">{{ seconds }} 秒</span>
          <progress v-if="pending" :value="progress.percent" max="100" class="h-2 flex-1" />
          <span v-if="progress.percent != null">{{ progress.percent }}%</span>
          <span class="select-text text-muted-foreground truncate">任务 {{ progress.id }}</span>
        </div>
        <div v-if="focused" role="status" class="flex gap-3 items-center text-xs">
          <strong>{{ statusNames[focused.status] || focused.status }}</strong>
          <span v-if="focused.active" class="text-muted-foreground">关闭调试窗口后继续运行</span>
          <progress v-if="focused.active" :value="focused.percent" max="100" class="h-2 flex-1" />
          <span v-if="focused.percent != null">{{ focused.percent }}%</span>
          <span class="select-text truncate text-muted-foreground">{{ focused.remoteId || focused.title }}</span>
        </div>
        <HttpResponse :limit="focused?.count || progress?.count" :key="requestId + focus" :plugin-id="id" :page="account" :route="selected" :image-route="info?.imageRoute" :response="taskResult || response" :stream="stream" :pending="pending || !!focused?.active" :path="sentPath || path"
          :elapsed="taskResult ? undefined : elapsed" :error="error || queueError || focused?.error || ''" />
      </section>
    </div>
  </main>
</template>

<style scoped>
select, input, textarea { border: 1px solid var(--border); background: var(--background); border-radius: 6px; padding: 6px 10px; }
label { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 6px; font-size: 12px; }
textarea { flex: 1; min-height: 0; resize: none; font-family: monospace; }
</style>
