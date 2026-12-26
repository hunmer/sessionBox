export type {
  Proxy, Workspace, Group, Container, Page,
  Tab, BookmarkFolder, Bookmark, NavState, Extension,
  PasswordField, PasswordEntry, DefaultBrowserResult, SiteDataInfo, SearchEngine,
  SplitPaneData, SplitNodeData, SplitLayoutData, SavedSplitSchemeData, TabImplementation,
  ChatCompletionParams,
} from '../../shared/models'

export interface ExtensionDownloadProgress {
  received: number
  total: number | null
}

// 快捷键条目
export interface ShortcutItem {
  id: string
  label: string
  accelerator: string
  global: boolean
  enabled: boolean
  supportsGlobal: boolean
  defaultAccelerator: string
  group: string
}

/** 快捷键分组 */
export interface ShortcutGroup {
  key: string
  label: string
}

/** 插件目录信息（plugin:get-dir 返回） */
export interface PluginsDirInfo {
  /** 当前生效的插件目录 */
  current: string
  /** 默认插件目录（未自定义时生效） */
  default: string
  /** 是否使用了自定义目录 */
  isCustom: boolean
}

export type { PluginMeta, SyncTypes, SyncConfig, SyncCookie, ExternalAuthBrowser, ExternalAuthResult } from '../../shared/models'
