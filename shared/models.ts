// 代理配置
export interface Proxy {
  id: string
  name: string
  enabled?: boolean // 代理是否启用（默认 true）
  proxyMode?: 'global' | 'custom' | 'pac_url'
  type?: 'socks5' | 'http' | 'https'
  host?: string
  port?: number
  username?: string
  password?: string
  pacScript?: string
  pacUrl?: string
}

// 工作区
export interface Workspace {
  id: string
  source?: 'agent' | 'user' // 旧工作区没有来源，按用户创建保护
  title: string
  color: string
  order: number
  isDefault?: boolean // 默认工作区标记
  icon?: string // 工作区图标（emoji / lucide:xxx / img:xxx）
}

// 分组
export interface Group {
  id: string
  name: string
  order: number
  icon?: string // 分组图标（emoji / lucide:xxx / img:xxx）
  proxyId?: string // 分组级代理绑定
  color?: string // 分组颜色
  workspaceId?: string // 所属工作区
}

// 容器
export interface Container {
  id: string
  type?: 'sessionbox' | 'chrome' // 旧容器默认使用 SessionBox
  name: string
  icon: string
  proxyId?: string // 容器级代理（优先于分组代理）
  autoProxyEnabled?: boolean // 是否自动将绑定代理应用到当前容器 session
  order: number
}

// 页面
export interface Page {
  id: string
  groupId: string
  parentId?: string        // 父页面 id，空 = 顶层页面（子页面通过 parentId 认领父级）
  containerId?: string    // 空 = 走默认容器
  name: string
  icon: string
  url: string             // 默认启动 URL
  order: number
  proxyId?: string        // 页面级代理（覆盖容器代理）
  userAgent?: string
}

// 标签页（持久化模型）
export interface Tab {
  id: string
  standaloneContainerId?: string // 未关联页面的标签也要保留指定容器
  opensInChrome?: boolean // 由主进程根据标签所属容器生成
  pageId: string
  title: string
  url: string
  originUrl?: string // 创建时的初始 URL，不随导航变化
  order: number
  pinned?: boolean // 固定标签
  muted?: boolean // 静音标签
  workspaceId?: string // 无 pageId 关联时的工作区归属
}

// 书签文件夹
export interface BookmarkFolder {
  id: string
  name: string
  parentId: string | null // null = 根级
  order: number
}

// 书签
export interface Bookmark {
  id: string
  title: string
  url: string
  pageId?: string // 可选绑定页面，使用其 partition
  favicon?: string   // 图标 URL
  folderId: string   // 所属文件夹
  order: number      // 排序
}

// 导航状态（运行时，不持久化）
export interface NavState {
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
}

// 扩展配置
export interface Extension {
  id: string
  name: string
  path: string  // 扩展目录路径
  enabled: boolean
  pinned?: boolean
  icon?: string
  electronExtensionId?: string
  userScriptsEnabled?: boolean
  compatibilityWarnings?: string[]
}

// 密码/笔记字段
export interface PasswordField {
  id: string
  name: string
  type: 'text' | 'textarea' | 'checkbox'
  value: string
  protected?: boolean  // 密码类字段，显示遮罩
}

// 密码/笔记条目
export interface PasswordEntry {
  id: string
  siteOrigin: string   // 站点 origin，如 "https://github.com"
  siteName?: string    // 站点显示名
  name: string         // 条目名称，如 "个人账号"
  fields: PasswordField[]
  order: number
  createdAt: number
  updatedAt: number
}

export interface DefaultBrowserResult {
  isDefault: boolean
  requiresSystemSelection: boolean
  openedSystemSettings: boolean
}

// 站点数据信息（cookie / storage 占用）
export interface SiteDataInfo {
  origin: string
  hostname: string
  cookieCount: number
  storageBytes: number   // localStorage 估算字节
  usageBytes: number     // 总占用（含 IndexedDB / Cache / SW，来自 navigator.storage.estimate）
  quotaBytes: number     // 配额上限
}

// 搜索引擎
export interface SearchEngine {
  id: string
  name: string
  url: string  // 搜索 URL，用 %s 占位代表用户输入
  icon?: string
}

// 分屏相关类型
export interface SplitPaneData {
  id: string
  activeTabId: string | null
  order: number
}

export interface SplitNodeData {
  kind: 'pane' | 'branch'
  paneId?: string
  direction?: 'horizontal' | 'vertical'
  sizes?: number[]
  children?: SplitNodeData[]
}

export interface SplitLayoutData {
  presetType: string
  panes: SplitPaneData[]
  direction: 'horizontal' | 'vertical'
  sizes: number[]
  manualAdjustEnabled?: boolean
  root?: SplitNodeData
}

export interface SavedSplitSchemeData {
  id: string
  name: string
  presetType: string
  direction: 'horizontal' | 'vertical'
  paneCount: number
  sizes: number[]
  root?: SplitNodeData
}

export type TabImplementation = 'browsercontent' | 'webview'
export type PageShareAction = 'screenshot' | 'element' | 'select' | 'print'
export type ScreenshotPreviewAction = 'copy' | 'save' | 'discard'

// API 代理请求参数
export interface ChatCompletionParams {
  providerId: string
  modelId: string
  system?: string
  messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>
  tools?: Array<Record<string, unknown>>
  stream: boolean
  maxTokens?: number
  thinking?: { type: 'enabled'; budgetTokens: number }
  targetTabId?: string
  enabledToolNames?: string[]
}

/** 各数据类型的同步开关 */
export interface SyncTypes {
  bookmarks: boolean
  history: boolean
  extensions: boolean
  plugins: boolean
  proxies: boolean
  /** 容器元数据 + 各容器 cookies */
  containers: boolean
}

export interface SyncConfig {
  /** 后端地址，如 http://192.168.1.5:37400 */
  serverUrl: string
  /** 用户标识符（免密） */
  userId: string
  types: SyncTypes
  /** 上次成功同步时间戳 */
  lastSyncAt: number
}

/** 可被同步的 Cookie 字段（与 Electron cookies.get 返回 / cookies.set 参数对齐） */
export interface SyncCookie {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  hostOnly?: boolean
  session?: boolean
  /** Unix 秒；缺省为会话 cookie */
  expirationDate?: number
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
}

export type ExternalAuthBrowser = 'chrome' | 'edge'

export interface ExternalAuthResult {
  ok: boolean
  pending?: boolean
  cookieCount?: number
  finalUrl?: string
  error?: string
}

/** 插件元信息（info.json 内容） */
export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  author: {
    name: string
    email?: string
    url?: string
  }
  tags?: string[]
  minAppVersion?: string
  hasView?: boolean
  defaultBehavior?: { type: 'browserWindow'; url: string } | { type: 'httpDebug'; workbench?: string }
}

/** 插件列表展示用的元信息 */
export interface PluginMeta {
  id: string
  name: string
  version: string
  description: string
  author: PluginInfo['author']
  tags: string[]
  hasView: boolean
  enabled: boolean
  iconPath: string
  defaultBehavior?: PluginInfo['defaultBehavior']
}
