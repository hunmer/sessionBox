export type HttpGuideAction = 'prompt' | 'download' | 'link'

export type HttpOptions =
  | { source: 'pages'; hosts: string[] }
  | { source: 'route'; path: string; items?: string; value?: string; label?: string; kind?: string }

export interface HttpOption {
  value: string
  label: string
}

export interface HttpOptionRequest {
  pluginId: string
  route: string
  name: string
  page?: string
  authorization?: string
}

export interface HttpField {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object' | 'file'
  description?: string
  required?: boolean
  default?: unknown
  example?: unknown
  options?: HttpOptions
  enum?: (string | number | boolean)[]
  min?: number
  max?: number
  items?: HttpField
  fields?: HttpParam[]
}

export interface HttpParam extends HttpField {
  name: string
  in?: 'path' | 'query' | 'header' | 'body'
}

export interface HttpUpload {
  path: string
  field: string
  result: string
  accept: string[]
  maxMB: number
  maxFiles?: number
}

export interface HttpTask {
  concurrency?: number
  submit: Record<string, string | number | boolean>
  path: string
  id?: string
  status?: string
  progress?: string
  success: string[]
  failure: string[]
  intervalMs?: number
  attempts?: number
  retryNotFound?: number
  countField?: string
}

export interface HttpForm {
  uploads?: Record<string, HttpUpload>
  showWhen?: Record<string, { field: string; equals?: string | number | boolean }>
  task?: HttpTask
  history?: { path?: string; limit: number; titleField?: string; reuse?: string[] }
  title: string
  submit?: string
  workbenchLabel?: string
  groups: { title: string; fields: string[]; collapsed?: boolean }[]
}

export interface RouteInfo {
  form?: HttpForm
  imageRoute?: string
  description?: string
  params?: HttpParam[]
}

export interface PluginAccountState {
  pages: HttpOption[]
  selected: string
  activeLabel?: string
  value: string
  error?: string
  tab: boolean
}

export type TaskScope = { pluginId: string; page: string; route: string }
export type TaskEntry = {
  id: string
  remoteId?: string
  status: string
  time: number
  title?: string
  count?: number
  active?: boolean
  percent?: number
  params?: Record<string, unknown>
  error?: string
}
export type QueueAction = { type: 'list' } | { type: 'add'; body: string } |
  { type: 'stop' | 'forget' | 'result'; id: string }
