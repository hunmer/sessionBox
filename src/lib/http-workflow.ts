import type { HttpForm, HttpParam, HttpUpload, TaskEntry } from '../../shared/plugin-http'

import { jsonResult } from '../../shared/http-task'

type Result = { status: number; text: string }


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

export async function uploadImage(config: HttpUpload, file: File,
  send: (path: string, body: Record<string, string>) => Promise<Result>, read = dataUrl): Promise<string> {
  if (!config.accept.includes(file.type)) throw new Error('请选择 ' + config.accept.map(t => t.split('/')[1]).join('、') + ' 图片')
  if (!file.size || file.size > config.maxMB * 1024 ** 2) throw new Error('图片不能为空且不能超过 ' + config.maxMB + ' MB')
  const data = jsonResult(await send(config.path, { [config.field]: await read(file) }))
  const url = data?.[config.result]
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('上传未返回有效图片地址')
  return url
}
