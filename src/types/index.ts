export type {
  Proxy, Workspace, Group, Container, Page,
  Tab, BookmarkFolder, Bookmark, NavState, Extension,
  PasswordField, PasswordEntry, DefaultBrowserResult, SiteDataInfo, SearchEngine,
  ChatCompletionParams,
} from '../../shared/models'

// 嗅探到的网络资源
export interface SniffedResource {
  id: string
  url: string
  type: 'video' | 'audio' | 'image'
  mimeType: string
  size?: number
  timestamp: number
}

export type {
  SplitPane,
  SplitPresetType,
  SplitLayoutType,
  SplitDirection,
  SplitDropPosition,
  SplitLeafNode,
  SplitBranchNode,
  SplitNode,
  SplitLayout,
  SavedSplitScheme,
  PaneBounds
} from './split'

export type { PluginInfo, PluginMeta, PluginContext, PluginInstance, RemotePlugin } from './plugin'

// ==================== AI Chat 类型 ====================

export interface ChatSession {
  id: string
  title: string
  scope: string               // 会话归属的作用域（agent / ...）
  browserViewId: string | null
  modelId: string
  providerId: string
  createdAt: number
  updatedAt: number
  messageCount: number
}

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
  status: 'pending' | 'running' | 'completed' | 'error'
  result?: unknown
  error?: string
  startedAt?: number
  completedAt?: number
  /** 工具调用在文本中的位置（字符偏移量），用于按顺序穿插渲染 */
  textPosition?: number
  /** 流式事件到达顺序，用于同一 textPosition 下稳定排序 */
  renderOrder?: number
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

export interface ChatThinkingBlock {
  index: number
  content: string
  /** thinking 开始时对应的文本偏移，用于稳定穿插到 tool/text 之间 */
  textPosition?: number
  /** 流式事件到达顺序，用于同一 textPosition 下稳定排序 */
  renderOrder?: number
}

export interface ChatMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  toolCalls?: ToolCall[]
  toolResult?: unknown
  thinkingBlocks?: ChatThinkingBlock[]
  images?: string[]
  modelId?: string
  usage?: TokenUsage
  createdAt: number
}

export interface AIProvider {
  id: string
  name: string
  apiBase: string
  apiKey: string
  models: AIModel[]
  enabled: boolean
  createdAt: number
}

export interface AIModel {
  id: string
  name: string
  providerId: string
  maxTokens: number
  supportsVision: boolean
  supportsThinking: boolean
}

/** ChatInput 工具下拉展示项 */
export interface ToolDisplayItem {
  name: string
  description: string
  category: string
}

// 浏览器交互工具参数
export interface BrowserClickArgs {
  selector?: string
  x?: number
  y?: number
  tabId?: string
}

export interface BrowserTypeArgs {
  text: string
  selector?: string
  tabId?: string
}

export interface BrowserScrollArgs {
  direction: 'up' | 'down' | 'left' | 'right'
  amount: number
  tabId?: string
}

export interface BrowserSelectArgs {
  selector: string
  value: string
  tabId?: string
}

export interface BrowserHoverArgs {
  selector: string
  tabId?: string
}

export interface BrowserGetContentArgs {
  tabId?: string
}

export interface BrowserGetDomArgs {
  selector: string
  tabId?: string
}

export interface BrowserScreenshotArgs {
  tabId?: string
  format?: 'png' | 'jpeg'
}
