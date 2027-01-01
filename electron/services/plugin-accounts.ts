import type { PluginAccountState } from '../../shared/plugin-http'
import type { PluginStorage } from './plugin-storage'

type Page = { id: string; name: string; url: string }
type View = { pageId: string; tabId: string; url: string }

export function sitePages(hosts: string[], pages: Page[], views: View[]) {
  const matches = (url: string) => {
    try {
      const { hostname, protocol } = new URL(url)
      return ['http:', 'https:'].includes(protocol) && hosts.some(host =>
        hostname === host.toLowerCase() || hostname.endsWith('.' + host.toLowerCase()))
    } catch { return false }
  }
  const open = new Set(views.map(v => v.pageId))
  const tabs = new Map(views.filter(v => matches(v.url)).map(v => [v.pageId, v.tabId]))
  const filtered = pages.filter(p => matches(p.url) || tabs.has(p.id))
  const names = new Map<string, number>()
  for (const p of filtered) names.set(p.name, (names.get(p.name) || 0) + 1)
  return filtered.sort((a, b) => Number(open.has(b.id)) - Number(open.has(a.id))).map(p => {
    const suffix = (names.get(p.name) || 0) > 1 ? ' · ' + p.id.slice(-6) : ''
    return { value: p.id, tabId: tabs.get(p.id), label: (p.name || p.id) + suffix + (open.has(p.id) ? ' · 已打开' : ' · 未打开') }
  })
}

export async function resolveAccount(storage: Pick<PluginStorage, 'get' | 'set'>, hosts: string[], tab: boolean,
  pages: Page[], views: View[], choice?: string): Promise<PluginAccountState> {
  const options = sitePages(hosts, pages, views)
  const key = 'sessionbox.selectedPageId'
  const selected = choice ?? (await storage.get(key) || '')
  const page = selected ? options.find(item => item.value === selected) :
    tab ? options.find(item => item.tabId) : options[0]
  if (choice !== undefined) {
    if (choice && !page) throw new Error('页面不存在或不属于当前插件站点')
    await storage.set(key, choice)
  }
  const value = (tab ? page?.tabId : page?.value) || ''
  const error = selected && !page ? '上次选择的页面已失效，请重新选择' :
    tab && !value ? '请先打开对应站点的标签页，再刷新账号' : undefined
  return { selected, activeLabel: page?.label, value, tab, error, pages: options.map(({ value, label }) => ({ value, label })) }
}
