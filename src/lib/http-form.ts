import type { HttpField, HttpParam } from '../../shared/plugin-http'

export function initialValue(field: HttpField, example = false): any {
  const value = (example ? field.example : undefined) ?? field.default
  if (value != null) return JSON.parse(JSON.stringify(value))
  if (field.type === 'object') {
    return Object.fromEntries((field.fields || []).map(f => [f.name, initialValue(f, example)]))
  }
  if (field.type === 'array') return field.required ? [initialValue(field.items || { type: 'string' }, example)] : []
  return ''
}

export function initialValues(params: HttpParam[], example = false) {
  return params.map(field => initialValue(field, example))
}

// 调试专用的 512×512 双色棋盘 PNG，无需读取个人文件或访问图床。
const png = 'iVBORw0KGgoAAAANSUhEUgAAAgAAAAIAAQMAAADOtka5AAAABlBMVEVAa5j21ZZoQzT9AAAAlklEQVR42u3QIQ4AAAgDMf7/afA4Mklnl1Rc1VqvXX8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/ANEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACkgCYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSQDQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAhMFx9w7LZGvMfAAAAAElFTkSuQmCC'
const image = 'data:image/png;base64,' + png
const samples: Record<string, string | number> = {
  prompt: '清晨湖畔的松林，薄雾与日光', input: '你好，世界', js: 'document.title',
  size: '1024x1024', ratio: '16:9', n: 1, style: 'none', scene: 'none',
  stylize: 100, chaos: 0, weird: 0, stop: 100, quality: 1,
  temperature: 0.7, max_tokens: 512, filename: 'sample.png', content_base64: png,
  negative_prompt: '模糊，低清晰度'
}
const sampleIds: Record<string, string> = {
  post: '7665364150679587323', file: '0000000000000000', conversation: '0000000000000000000',
  job: '00000000-0000-4000-8000-000000000000', uri: 'sample.png'
}

export function sampleReference(name: string, value: unknown) {
  return ['id', 'job_id', 'conversation_id', 'file_id', 'uri'].includes(name) &&
    typeof value === 'string' && Object.values(sampleIds).includes(value)
}

// 只在当前调试窗口和当前账号中复用成功响应的标识，不保存响应正文。
export function rememberResult(recent: Record<string, string>, route: string, data: any) {
  if (!data || typeof data !== 'object') return
  function save(name: string, value: unknown) {
    if ((typeof value === 'string' && value) || Number.isSafeInteger(value)) recent[name] = String(value)
  }
  if (route === 'GET /v1/posts') save('post', data.posts?.[0]?.id)
  if (route === 'POST /v1/collect') save('collection', data.id)
  if (route === 'POST /v1/files') {
    save('file', data.id)
    save('uri', data.uri)
  }
  if (route === 'GET /v1/tasks') save('task', data.data?.[0]?.id)
  if (route === 'GET /v1/images/history') save('job', data.data?.[0]?.id)
  if (route.startsWith('POST /v1/images/')) save('job', data.id)
  if (route === 'POST /v1/videos/generations') save('conversation', data.dola?.conversation_id)
  save('task', data.history_id ?? data.task_id)
  save('file', data.data?.[0]?.url?.match?.(/\/v1\/files\/([a-f0-9]+)$/)?.[1])
}

// 测试值仅用于调试表单，不改变插件的 API 默认行为。
export function debugValues(params: HttpParam[], route: string, recent: Record<string, string> = {}, example = false): any[] {
  const resource = route.includes('/posts/') ? 'post' : route.includes('/images/') ? 'job'
    : route.includes('/files/') ? 'file' : route.includes('/jobs/') ? 'collection' : 'task'
  const references: Record<string, string> = {
    id: resource, job_id: 'job', conversation_id: 'conversation', file_id: 'file', uri: 'uri'
  }
  return params.map(field => {
    const { name, type } = field
    if (route === 'POST /admin/api/cookies/import' && name === 'cookies') return 'sessionbox_debug=1'
    if (/authorization|cookie|token$|password|secret|api[_-]?key/i.test(name)) return ''
    if (field.options) return initialValue(field)
    if (field.default != null || field.example != null) return initialValue(field, example || field.default == null)
    if (type === 'object') {
      const children = field.fields || []
      const values = debugValues(children, route, recent, example)
      return Object.fromEntries(children.map((child, i) => [child.name, values[i]]))
    }
    if (field.enum?.length) return field.enum[0]
    if (field.required || field.in === 'path') {
      if (type === 'file') return new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'sample.png', { type: 'image/png' })
      if (name === 'image') return image
      if (name === 'images') return [image]
      const ref = references[name]
      if (type === 'string' && Object.hasOwn(references, name)) return recent[ref] || sampleIds[ref] || sampleIds.job
      if (type === 'array' && field.items) return debugValues([{ ...field.items, name: 'item', required: true }], route, recent, example)
      if (type === 'boolean') return false
      if (type === 'number' || type === 'integer') return field.min ?? Math.min(1, field.max ?? 1)
    }
    if (name === 'prompt' && route.includes('/edits') && !field.required) return ''
    if (Object.hasOwn(samples, name)) return samples[name]
    return type === 'string' && (field.required || field.in === 'path') ? '测试' : initialValue(field)
  })
}

function parse(field: HttpField, value: any, name: string): any {
  if (field.type === 'object') {
    const entries = (field.fields || []).map(f => [f.name, parse(f, value?.[f.name], name + '.' + f.name)])
    value = Object.fromEntries(entries.filter(([, v]) => v !== undefined))
    if (!Object.keys(value).length) value = undefined
  }
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) {
    if (field.required) throw new Error('请填写 ' + name)
    return undefined
  }
  if (field.type === 'array') {
    return value.map((v: unknown, i: number) => parse({ type: 'string', ...field.items, required: true }, v, name + '[' + i + ']'))
  }
  if (field.type === 'number' || field.type === 'integer') {
    value = Number(value)
    if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))) throw new Error(name + ' 数字格式错误')
    if (field.min != null && value < field.min) throw new Error(name + ' 最小值为 ' + field.min)
    if (field.max != null && value > field.max) throw new Error(name + ' 最大值为 ' + field.max)
  }
  if (field.enum && !field.enum.includes(value)) throw new Error(name + ' 取值无效')
  return value
}

export function locationOf(method: string, field: HttpParam) {
  return field.in ?? (['GET', 'HEAD'].includes(method) ? 'query' : 'body')
}

export async function buildRequest(method: string, path: string, params: HttpParam[], values: any[]) {
  const headers: Record<string, string> = {}
  const data: Record<string, any> = Object.create(null)
  const query = new URLSearchParams()
  for (const [i, field] of params.entries()) {
    const where = locationOf(method, field)
    const value = parse(where === 'path' ? { ...field, required: true } : field, values[i], field.name)
    if (value === undefined) continue
    if (where === 'path') {
      if (value === '.' || value === '..') throw new Error(field.name + ' 路径无效')
      path = path.split('/').map(s => s === ':' + field.name ? encodeURIComponent(value) : s).join('/')
    } else if (where === 'query') {
      for (const item of Array.isArray(value) ? value : [value]) query.append(field.name, String(item))
    } else if (where === 'header') headers[field.name] = String(value)
    else data[field.name] = value
  }
  if (query.size) path += '?' + query.toString()
  if (params.some(f => f.type === 'file')) {
    const form = new FormData()
    for (const [key, value] of Object.entries(data)) {
      for (const item of Array.isArray(value) ? value : [value]) form.append(key, item)
    }
    const encoded = new Response(form)
    headers['Content-Type'] = encoded.headers.get('content-type')!
    return { path, headers, body: new Uint8Array(await encoded.arrayBuffer()) }
  }
  const hasBody = !['GET', 'HEAD'].includes(method)
  if (hasBody && !Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
  return { path, headers, body: hasBody ? JSON.stringify(data) : '' }
}
