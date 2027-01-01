import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { HttpField, HttpParam, RouteInfo } from '../../shared/plugin-http'

type Plugin = { pluginId: string; routes: string[]; metadata: Record<string, RouteInfo> }
const sensitive = /authorization|cookie|token|password|secret|api[-_]?key|session[-_]page|page_id|tabId/i

function cell(value: unknown) {
  return String(value ?? '').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
}

function location(method: string, field: HttpParam) {
  return field.in ?? (['GET','HEAD'].includes(method) ? 'query' : 'body')
}

function fieldRows(field: HttpField, name: string, where: string): string[] {
  const notes = [field.description]
  if (field.min != null) notes.push('最小 ' + field.min)
  if (field.max != null) notes.push('最大 ' + field.max)
  if (!sensitive.test(name)) {
    if (field.enum) notes.push('枚举 ' + JSON.stringify(field.enum))
    if (field.type !== 'object' && field.type !== 'array') {
      if (field.default != null) notes.push('默认 ' + JSON.stringify(field.default))
      if (field.example != null) notes.push('示例 ' + JSON.stringify(field.example))
    }
  }
  const source = field.options
  if (source?.source === 'route') notes.push('选项 GET ' + source.path + ' → ' + (source.items || 'data') + '[].' + (source.value || 'id'))
  if (source?.source === 'pages') notes.push('SessionBox 页面 ID')
  const children = (field.fields ?? []).flatMap(child => fieldRows(child, name + '.' + child.name, where))
  if (field.items) children.push(...fieldRows(field.items, name + '[]', where))
  const row = [name, where, field.type, field.required || where === 'path' ? '是' : '否', notes.filter(Boolean).join('，')]
  return ['| ' + row.map(cell).join(' | ') + ' |', ...children]
}

function example(field: HttpField, name: string): unknown {
  if (sensitive.test(name)) return field.required ? '<' + name + '>' : undefined
  if (field.fields) return Object.fromEntries(field.fields.map(f => [f.name, example(f, f.name)]))
  if (field.items) {
    if (!field.required && field.default == null && field.example == null) return undefined
    if (!field.items.fields && !field.items.items) {
      const sample = field.example ?? field.default
      if (Array.isArray(sample) && sample.every(v => ['string', 'number', 'boolean'].includes(typeof v))) return sample
    }
    return [example({ ...field.items, required: true }, name)]
  }
  return field.example ?? field.default ?? (field.required ? field.enum?.[0] ?? '<' + name + '>' : undefined)
}

export function guideUrls(base: string) {
  const url = new URL(base)
  const docs = url.origin + '/docs/' + url.pathname.split('/').pop()
  return { json: docs + '/openapi.json', markdown: docs + '/api.md' }
}

function objectSchema(fields: HttpParam[], parent = '') {
  const required = fields.filter(f => f.required).map(f => f.name)
  return {
    type: 'object',
    properties: Object.fromEntries(fields.map(f => [f.name, schema(f, parent + f.name)])),
    ...(required.length ? { required } : {})
  }
}

function schema(field: HttpField, name: string): Record<string, unknown> {
  const result: Record<string, unknown> = { type: field.type }
  if (field.description) result.description = field.description
  if (field.type === 'file') return { ...result, type: 'string', format: 'binary' }
  if (field.type === 'object') Object.assign(result, objectSchema(field.fields || [], name + '.'))
  if (field.type === 'array') result.items = schema(field.items ?? { type: 'string' }, name + '[]')
  if (field.min != null) result.minimum = field.min
  if (field.max != null) result.maximum = field.max
  if (field.options?.source === 'route') result['x-options'] = field.options
  if (!sensitive.test(name) && !['object', 'array'].includes(field.type)) {
    if (field.enum?.length) {
      const types = new Set(field.enum.map(v => typeof v))
      if (types.size === 1) result.enum = field.enum
      else {
        delete result.type
        result.oneOf = [...types].map(type => ({ type, enum: field.enum!.filter(v => typeof v === type) }))
      }
    }
    if (field.default != null) result.default = field.default
    if (field.example != null) result.example = field.example
  }
  return result
}

export function openApi(plugin: Plugin, base: string) {
  const paths: Record<string, Record<string, unknown>> = Object.create(null)
  const ids = new Set<string>()
  let bearer = false
  for (const route of plugin.routes) {
    const [method, raw] = route.split(' ')
    const verb = method.toLowerCase()
    if (!['get','post','put','patch','delete','head','options','trace'].includes(verb)) continue
    const path = raw.replace(/\/:([\w-]+)(?=\/|$)/g, '/{$1}')
    const info = plugin.metadata[route]
    const fields = info?.params ?? []
    const params = []
    const body = []
    const name = (verb + '_' + raw).replace(/[^a-zA-Z0-9]+/g, '_').replace(/_$/, '')
    let operationId = name
    for (let n = 2; ids.has(operationId); n++) operationId = name + '_' + n
    ids.add(operationId)
    const responses: Record<string, unknown> = {
      '200': { description: '请求成功' },
      default: { description: '检查 HTTP 状态码和响应体获取错误信息' }
    }
    const operation: Record<string, unknown> = { operationId, summary: info?.description || route, responses }
    for (const match of path.matchAll(/\{([^}]+)\}/g)) {
      const field = fields.find(f => f.name === match[1] && f.in === 'path') ?? { type: 'string' as const }
      params.push({ name: match[1], in: 'path', required: true, schema: schema(field, match[1]) })
    }
    for (const field of fields) {
      const place = location(method, field)
      if (place === 'path') continue
      if (place === 'body') {
        body.push(field)
        continue
      }
      if (place === 'header' && /^authorization$/i.test(field.name)) {
        bearer = true
        operation.security = field.required ? [{ bearerAuth: [] }] : [{}, { bearerAuth: [] }]
        continue
      }
      if (place === 'header' && /^(accept|content-type)$/i.test(field.name)) continue
      params.push({ name: field.name, in: place, required: !!field.required, description: field.description, schema: schema(field, field.name) })
    }
    if (params.length) operation.parameters = params
    if (body.length) {
      const mime = body.some(f => f.type === 'file') ? 'multipart/form-data' : 'application/json'
      operation.requestBody = { required: body.some(f => f.required), content: { [mime]: { schema: objectSchema(body) } } }
    }
    if (fields.some(f => f.name === 'stream')) {
      responses['200'] = { description: '普通或流式响应', content: {
        'application/json': { schema: { type: 'object' } }, 'text/event-stream': { schema: { type: 'string' } }
      } }
    }
    const task = info?.form?.task
    if (task) {
      responses['202'] = { description: '已提交，使用 GET ' + task.path + ' 查询任务状态' }
      operation['x-task'] = { path: task.path, id: task.id || 'id', status: task.status || 'status',
        success: task.success, failure: task.failure, intervalMs: task.intervalMs ?? 3000 }
    }
    ;(paths[path] ??= Object.create(null))[verb] = operation
  }
  return {
    openapi: '3.0.3',
    info: { title: plugin.pluginId + ' HTTP API', version: '1.0.0' },
    servers: [{ url: base }], paths,
    externalDocs: { description: 'SessionBox 接入说明', url: guideUrls(base).markdown },
    ...(bearer ? { components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } } } : {})
  }
}

export function describe(plugin: Plugin, base: string) {
  const lines = ['# ' + plugin.pluginId + ' HTTP API', '', '基础地址 `' + base + '`', '',
    'OpenAPI JSON ' + guideUrls(base).json, '',
    '在运行 SessionBox 的电脑上调用。保持插件启用，按需打开并登录对应站点。将下列相对路径拼接到基础地址，保留插件前缀。',
    '路径中的 :id 等占位符需替换为 URL 编码后的值。普通请求体使用 application/json，文件上传使用 multipart/form-data。鉴权按接口要求从本机环境读取。',
    '检查 HTTP 状态码和响应类型。text/event-stream 按空行分隔事件，读取 data 行，遇到 [DONE] 结束。提交超时请先核对任务状态，避免重复扣费。', '']
  if (plugin.routes.includes('GET /health')) lines.push('## 连通性检查', '', '```sh', 'curl -i "' + base + '/health"', '```', '')
  if (plugin.routes.includes('GET /v1/sessionbox/pages')) lines.push('多账号可通过 `GET /v1/sessionbox/pages` 查询页面，按接口声明传入 `x-session-page` 请求头或 `page_id`。', '')
  if (plugin.routes.includes('POST /v1/sessionbox/page')) lines.push('调用业务接口前，使用 `POST /v1/sessionbox/page` 选择账号页面。', '')
  for (const route of plugin.routes) {
    const info = plugin.metadata[route]
    const params = info?.params ?? []
    const method = route.split(' ')[0]
    lines.push('## ' + route, '', cell(info?.description), '')
    if (params.length) {
      lines.push('| 参数 | 位置 | 类型 | 必填 | 说明 |', '| --- | --- | --- | --- | --- |')
      for (const field of params) lines.push(...fieldRows(field, field.name, location(method, field)))
      lines.push('')
    }
    const body = params.filter(f => location(method, f) === 'body')
    const task = info?.form?.task
    if (body.some(f => f.type === 'file')) lines.push('使用 multipart/form-data 上传文件。', '')
    else if (body.length) {
      const payload = Object.fromEntries(body.map(field => [field.name, example(field, field.name)]))
      lines.push('请求体示例（替换占位符后使用）', '', '```json', JSON.stringify({ ...payload, ...task?.submit }, null, 2), '```', '')
    }
    for (const [name, config] of Object.entries(info?.form?.uploads ?? {})) {
      lines.push('上传 ' + name + ' 时 POST ' + config.path + '，将图片 Data URL 放入 JSON 字段 ' + config.field +
        '，读取响应的 ' + config.result + '。每张最多 ' + config.maxMB + ' MB，最多 ' + (config.maxFiles || 1) + ' 张。', '')
    }
    if (task) lines.push('异步提交后读取 ' + (task.id || 'id') + '，每 ' + (task.intervalMs ?? 3000) + ' ms 调用 GET ' + task.path +
      '，检查 ' + (task.status || 'status') + '。成功状态 ' + task.success.join('、') + '，失败状态 ' + task.failure.join('、') + '。', '')
  }
  return lines.join('\n')
}

export async function saveHttpGuide(plugin: Plugin, base: string, directory: string) {
  const name = plugin.pluginId.replace(/[^a-z0-9._-]/gi, '_') + '-http-api'
  const text = describe(plugin, base)
  const spec = JSON.stringify(openApi(plugin, base), null, 2)
  await mkdir(directory, { recursive: true })
  for (let n = 0; ; n++) {
    const prefix = join(directory, name + (n ? ' (' + n + ')' : ''))
    const file = prefix + '.md'
    const json = prefix + '.openapi.json'
    try {
      await writeFile(file, text, { flag: 'wx', mode: 0o600 })
      try {
        await writeFile(json, spec, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        await unlink(file)
        throw error
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    return file
  }
}

export function httpGuidePrompt(plugin: Plugin, base: string) {
  const links = guideUrls(base)
  return [
    '请在当前项目中接入 SessionBox 插件 ' + plugin.pluginId + ' 的 HTTP API。',
    '请先通过 HTTP GET 读取或直接导入 OpenAPI 3.0.3 文档：' + links.json,
    'Markdown 调用说明和示例：' + links.markdown,
    '基础地址：' + base,
    '请在运行 SessionBox 的电脑上访问这些地址。',
    '以文档为接口规格，按项目现有技术栈封装调用，基础地址可配置，凭据从环境读取。',
    '请处理参数校验、HTTP 错误和超时，按接口声明处理账号、模型、文件、流式响应或异步任务。' +
      (plugin.routes.includes('GET /health') ? '先通过 GET /health 验证连接。' : '') +
      '未经确认不要执行收费或有写入副作用的请求。完成后给出调用示例和验证结果。'
  ].join('\n')
}
