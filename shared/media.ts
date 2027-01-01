export type MediaCommand = 'play' | 'pause' | 'seek' | 'pip'

export interface PageMedia {
  title: string
  artist: string
  artwork: string
  paused: boolean
  position: number
  duration: number
  canPip: boolean
  pip: boolean
}
