import { z } from 'zod'

const id = z.string().min(1).refine(value => !/[\\/\0]/.test(value) && !['.', '..', '__proto__', 'constructor', 'prototype'].includes(value))
const text = z.string()
const icon = text.refine(value => !value.startsWith('img:') || /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(value.slice(4)))
const flag = z.boolean().optional()
const ordered = { id, order: z.number() }
const named = { ...ordered, name: text }
const webUrl = z.url({ protocol: /^https?$/ })
const header = { version: z.literal(1) }
const backup = z.discriminatedUnion('type', [
  z.object({
    ...header, type: z.literal('accounts'),
    workspaces: z.array(z.object({
      ...ordered, title: text, color: text, icon: icon.optional(), isDefault: flag, source: z.enum(['agent', 'user']).optional(),
    })).default([]),
    groups: z.array(z.object({
      ...named, icon: icon.optional(), color: text.optional(), proxyId: text.optional(), workspaceId: text.optional(),
    })),
    containers: z.array(z.object({
      ...named, icon, type: z.enum(['sessionbox', 'chrome']).optional(), proxyId: text.optional(), autoProxyEnabled: flag,
    })),
    pages: z.array(z.object({
      ...named, icon, url: z.union([webUrl, z.literal(''), z.literal('about:blank')]), groupId: text,
      parentId: text.optional(), containerId: text.optional(), proxyId: text.optional(), userAgent: text.optional(),
    })).default([]),
  }),
  z.object({
    ...header, type: z.literal('bookmarks'),
    bookmarkFolders: z.array(z.object({ ...named, parentId: text.nullable() })),
    bookmarks: z.array(z.object({
      ...ordered, title: text, url: webUrl, pageId: text.optional(), favicon: text.optional(), folderId: text,
    })),
  }),
  z.object({
    ...header, type: z.literal('passwords'),
    passwords: z.array(z.object({
      ...named, siteOrigin: text, siteName: text.optional(), createdAt: z.number(), updatedAt: z.number(),
      fields: z.array(z.object({ id, name: text, type: z.enum(['text', 'textarea', 'checkbox']), value: text, protected: flag })),
    })),
  }),
  z.object({
    ...header, type: z.literal('proxies'),
    proxies: z.array(z.object({
      id, name: text, enabled: flag, proxyMode: z.enum(['global', 'custom', 'pac_url']).optional(),
      type: z.enum(['socks5', 'http', 'https']).optional(), host: text.optional(), port: z.int().min(1).max(65535).optional(),
      username: text.optional(), password: text.optional(), pacScript: text.optional(), pacUrl: text.optional(),
    })),
  }),
  z.object({
    ...header, type: z.literal('history'),
    history: z.array(z.object({ url: webUrl, title: text, time: z.int().nonnegative() })),
  }),
])

export type Backup = z.infer<typeof backup>
export type DataKey = Backup['type']
export type MainDataKey = Exclude<DataKey, 'history'>

export function parseBackup(key: DataKey, input: unknown): Backup {
  const result = backup.safeParse(input)
  if (!result.success || result.data.type !== key) throw new Error('JSON 类别、版本或字段不匹配，请使用对应的导出文件')
  return result.data
}

export function mergeRows<T extends { id: string; parentId?: string | null }>(local: T[], incoming: T[]): T[] {
  const rows = new Map(local.map(row => [row.id, row]))
  for (const row of incoming) rows.set(row.id, row)
  const checked = new Set<string>()
  for (const row of incoming) {
    const path = new Set<string>()
    let current: T | undefined = row
    while (current && !checked.has(current.id)) {
      if (path.has(current.id)) throw new Error('文件中有循环的父子关系')
      path.add(current.id)
      current = current.parentId ? rows.get(current.parentId) : undefined
    }
    for (const key of path) checked.add(key)
  }
  return [...rows.values()]
}
