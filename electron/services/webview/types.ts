import type { BrowserWindow, Session } from 'electron'
import type { BaseTabView } from './tab-view'

export const BLOCKED_SCHEMES = [
  'bitbrowser',
  'microsoft-edge',
  'thunder',
  'xunlei',
  'ed2k',
  'flashget',
  'qqdl',
  'baidubar',
  'alipays',
  'weixin',
  'tg',
  'zoommtg',
  'teams',
  'slack',
  'discord',
  'spotify',
  'steam',
  'skype',
  'magnet',
  'vb-hyperlink'
]

export interface ViewEntry {
  view: BaseTabView
  tabId: string
  pageId: string
  containerId: string
  lastActiveAt: number
  hasPlayedMedia?: boolean
  agentPopup?: (url: string) => void
  initialNavigation?: Promise<void>
  googleLoginWindow?: BrowserWindow
  googleLogin?: { mode: 'chrome' | 'internal' | 'cancelled'; url: string; source: string }
  lastNonAuthUrl?: string
}

export interface FrozenTabInfo {
  url: string
  lastNonAuthUrl?: string
  pageId: string
  containerId: string
  snifferEnabled?: boolean
}

export interface PendingViewInfo {
  chrome?: boolean
  url: string
  pageId: string
  containerId: string
  lastNonAuthUrl?: string
}
