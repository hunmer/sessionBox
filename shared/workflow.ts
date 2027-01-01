/** 预设只保存结构，运行时提供的值和文件不写入预设。 */
export interface WorkflowField {
  key: string
  label: string
  type: 'text' | 'textarea' | 'email' | 'url' | 'tel' | 'password' | 'number' | 'date' | 'datetime-local' | 'time' | 'select' | 'checkbox' | 'file'
  required: boolean
  accept?: string
  options?: { label: string; value: string }[]
  placeholder?: string
  dateTimeSeparator?: ' '
}

interface Condition { field: string; equals: string | boolean }

export interface WorkflowLocator {
  css?: string
  tag?: string
  text?: string
  index?: number
  name?: string
  placeholder?: string
  aria?: string
  testId?: string
  id?: string
  inputType?: string
}

export interface WorkflowTarget {
  locator: WorkflowLocator
  field?: Omit<WorkflowField, 'key'>
}

export interface WorkflowStep {
  id: string
  type: 'navigate' | 'move' | 'click' | 'fill' | 'select' | 'check' | 'file' | 'press' | 'scroll' | 'wait'
  url: string
  label?: string
  locator?: WorkflowLocator
  field?: string
  key?: string
  dy?: number
  ms?: number
  optional?: boolean
  when?: Condition
}

export interface WorkflowPreset {
  enabled?: boolean
  id: string
  kind: 'web-workflow'
  name: string
  initialUrl: string
  fields: WorkflowField[]
  steps: WorkflowStep[]
  checks?: ({ when?: Condition } & ({ checked: string } | { contains: string[] }))[]
  completion?: WorkflowCompletion
}

export interface WorkflowCompletion {
  successUrl?: string
  success?: string[]
  failure?: string[]
  pending?: string[]
  timeoutMs?: number
}

export interface WorkflowResume {
  token: string
  step: number
  phase: 'step' | 'result'
}
