export interface AgentSpace {
  workspaceId: string
  tabId: string
  title: string
  control: 'agent' | 'user'
}

export type SpaceControl = 'takeover' | 'resume' | 'stop'

export type CursorOptions = {
  humanize: boolean
  cursorSpeed: number
  idleMotion: boolean
}
