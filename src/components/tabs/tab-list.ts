import type { Tab } from '@/types'

export type TabRow = Tab & { groupName?: string; groupColor?: string; isGroupStart?: boolean }

// 以完整列表中的目标 ID 为锚点，视口外和折叠的标签也参与排序。
export function moveTab(tabs: TabRow[], source: string, target: string, after: boolean): string[] | null {
  const from = tabs.findIndex(tab => tab.id === source)
  if (from < 0 || tabs[from].pinned || source === target) return null
  const ids = tabs.map(tab => tab.id)
  ids.splice(from, 1)
  const anchor = ids.indexOf(target)
  if (anchor < 0) return null
  const to = anchor + Number(after)
  if (to === from) return null
  ids.splice(to, 0, source)
  return ids
}
