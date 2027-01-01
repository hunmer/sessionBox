import type { WebContents, WebFrameMain } from 'electron'
import type { MediaCommand, PageMedia } from '../../../shared/media'

// 在播放器所属的 frame 中独立执行，不依赖宿主变量。
export const inspectMedia = `async (index, action, value = 0) => {
  const items = Array.from(document.querySelectorAll('video,audio'))
  const score = (m) => {
    if (m === document.pictureInPictureElement) return 5
    if (m.ended || !m.readyState || (m.paused && !m.currentTime && !m.played?.length && !m.srcObject)) return 0
    return (m.paused ? 1 : 3) + (!m.muted && m.volume > 0 ? 1 : 0)
  }
  if (index == null) {
    const scores = items.map(score)
    index = scores.indexOf(Math.max(0, ...scores))
  }
  const m = items[index]
  if (!m || !score(m)) return null
  const pip = document.pictureInPictureElement === m
  const meta = navigator.mediaSession?.metadata
  const poster = meta?.artwork?.at(-1)?.src || m.poster || document.querySelector?.('meta[property="og:image"]')?.content || ''
  if (action === 'art') {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')
    const draw = (source, width, height) => {
      const size = Math.min(width, height)
      ctx.drawImage(source, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 256, 256)
      return canvas.toDataURL('image/jpeg', 0.85)
    }
    if (poster) {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.src = poster
      try {
        await img.decode()
        return draw(img, img.naturalWidth, img.naturalHeight)
      } catch { /* 封面不可读时尝试视频帧 */ }
    }
    return m.videoWidth ? draw(m, m.videoWidth, m.videoHeight) : ''
  }
  if (action === 'play') await m.play()
  if (action === 'pause') m.pause()
  if (action === 'seek' && Number.isFinite(m.duration)) m.currentTime = Math.min(m.duration, Math.max(0, value))
  if (action === 'pip') {
    if (pip) await document.exitPictureInPicture()
    else await m.requestPictureInPicture()
  }
  return {
    index, score: score(m), title: meta?.title || m.title || document.title || '',
    artist: meta?.artist || '', poster, paused: m.paused, position: m.currentTime,
    duration: Number.isFinite(m.duration) ? m.duration : 0, pip,
    canPip: pip || (m.tagName === 'VIDEO' && !!m.videoWidth && document.pictureInPictureEnabled && !m.disablePictureInPicture)
  }
}`

type Snapshot = Omit<PageMedia, 'artwork'> & { index: number, score: number, poster: string }

export interface MediaTarget {
  frame: WebFrameMain
  index: number
  score: number
  artKey: string
  state: PageMedia
}

async function run(frame: WebFrameMain, args: unknown[], gesture = false) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      frame.executeJavaScript(`(${inspectMedia})(...${JSON.stringify(args)})`, gesture) as Promise<Snapshot | string | null>,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), gesture ? 3000 : 1200) })
    ])
  } catch { return null } finally { clearTimeout(timer) }
}

export async function detectMedia(wc: WebContents): Promise<MediaTarget | null> {
  const targets = await Promise.all(wc.mainFrame.framesInSubtree.map(async frame => {
    const m = await run(frame, [])
    if (!m || typeof m === 'string' || !Number.isInteger(m.index) || !Number.isFinite(m.score)) return null
    return {
      frame, index: m.index, score: m.score, artKey: String(m.poster).slice(0, 2048),
      state: {
        title: String(m.title || wc.getTitle()).slice(0, 300), artist: String(m.artist).slice(0, 160),
        paused: !!m.paused, position: Number.isFinite(m.position) ? m.position : 0,
        duration: Number.isFinite(m.duration) ? m.duration : 0, pip: !!m.pip, canPip: !!m.canPip, artwork: ''
      }
    }
  }))
  return targets.reduce<MediaTarget | null>((best, item) => item && (!best || item.score > best.score) ? item : best, null)
}

export async function mediaArtwork(target: MediaTarget): Promise<string> {
  const data = await run(target.frame, [target.index, 'art'])
  return typeof data === 'string' && data.length < 300000 && data.startsWith('data:image/jpeg;base64,') ? data : ''
}

export async function controlMedia(target: MediaTarget, action: MediaCommand, value?: number) {
  if (!['play', 'pause', 'seek', 'pip'].includes(action) || (action === 'seek' && !Number.isFinite(value))) return false
  return !!await run(target.frame, [target.index, action, value], true)
}
