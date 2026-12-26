import type * as store from '../../electron/services/store'
import type { IpcAPI } from '../../preload'
import type * as ui from '../../src/types'
import type { SyncCookieItem } from '../../src/lib/sync-merge'
import type { SyncCookie } from '../../electron/services/sync-cookies'
import type { SyncConfig } from '../../electron/services/sync-store'

type Rows<K extends keyof IpcAPI> =
  IpcAPI[K] extends { list: (...args: any[]) => Promise<infer R> } ? R : never
// 普通双向赋值会漏掉缺少的可选字段。
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? true : false
type Check<T extends true> = T

type Stored = {
  workspace: ReturnType<typeof store.listWorkspaces>
  group: ReturnType<typeof store.listGroups>
  container: ReturnType<typeof store.listContainers>
  page: ReturnType<typeof store.listPages>
  tab: ReturnType<typeof store.listTabs>
  proxy: ReturnType<typeof store.listProxies>
  extension: ReturnType<typeof store.listExtensions>
  searchEngine: ReturnType<typeof store.listSearchEngines>
  bookmark: store.Bookmark[]
  bookmarkFolder: store.BookmarkFolder[]
  password: store.PasswordEntry[]
}

type Renderer = {
  workspace: ui.Workspace[]
  group: ui.Group[]
  container: ui.Container[]
  page: ui.Page[]
  tab: ui.Tab[]
  proxy: ui.Proxy[]
  extension: ui.Extension[]
  searchEngine: ui.SearchEngine[]
  bookmark: ui.Bookmark[]
  bookmarkFolder: ui.BookmarkFolder[]
  password: ui.PasswordEntry[]
}

type Bridge = { [K in keyof Stored]: Rows<K> }
type StoreToBridge = Check<Equal<Stored, Bridge>>
type BridgeToRenderer = Check<Equal<Bridge, Renderer>>
type SyncSettings = Check<Equal<SyncConfig, Awaited<ReturnType<IpcAPI['sync']['getConfig']>>>>
type SyncRead = Check<Equal<SyncCookie[], Awaited<ReturnType<IpcAPI['sync']['getContainerCookies']>>>>
type SyncWrite = Check<Equal<SyncCookieItem[], Parameters<IpcAPI['sync']['setContainerCookies']>[1]>>
type PluginList = Check<Equal<ui.PluginMeta[], Rows<'plugin'>>>
