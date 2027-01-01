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
