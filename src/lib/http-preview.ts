type Kind = 'image' | 'video' | 'audio'
type Media = { kind: Kind; url: string; job?: string; index?: number }

export function accountDetails(data: Record<string, any>): string[] {
  const items: string[] = []
  const credits = data.credit?.totalCredit ?? data.power?.usable ?? data.credits
  if (credits != null) items.push('积分 ' + credits + (data.power?.total != null ? ' / ' + data.power.total : ''))
  if (data.balance != null) items.push('余额 ' + data.balance)
  if (data.member) {
    const level = data.member.level || (data.member.effective ? '有效' : '无')
    items.push('会员 ' + level + (data.member.level && data.member.effective === false ? '（已失效）' : ''))
  }
  const concurrency = data.concurrency ?? data.power?.concurrent
  if (concurrency != null) items.push('并发 ' + concurrency)
  return items
}

function mediaKind(value: string): Kind | undefined {
  if (/^data:video|\.(mp4|webm|mov|m4v|ogv)$/i.test(value)) return 'video'
  if (/^data:audio|\.(mp3|wav|m4a|ogg|aac|flac|opus)$/i.test(value)) return 'audio'
  if (/^data:image|\.(png|gif|jpe?g|webp|avif|bmp)$/i.test(value)) return 'image'
}

export function parsePreview(text: string, mime: string, path: string, pending = false) {
  const media: Media[] = []
  const seen = new Set<string>()
  const hint = path.match(/\/(image|video|audio)s?\//)?.[1] as Kind | undefined
  let markdown = ''
  let reasoning = ''
  let json: string | number | boolean | unknown[] | Record<string, unknown> | null | undefined
  function add(value: unknown, kind?: Kind, job?: string, index?: number) {
    if (typeof value !== 'string' || seen.has(value) || media.length >= 64) return
    if (!/^https?:\/\//i.test(value) && !/^data:(image\/(png|jpeg|webp|gif|avif)|audio\/[\w.+-]+|video\/[\w.+-]+);base64,/i.test(value)) return
    const type = mediaKind(value.split(/[?#]/, 1)[0]) || kind || hint
    if (!type) return
    seen.add(value)
    media.push({ kind: type, url: value, job, index })
  }
  function read(item: any, depth = 0, job?: string, index?: number) {
    if (!item || depth > 6) return
    if (typeof item === 'string') { add(item); return }
    if (Array.isArray(item)) { item.forEach((child, i) => read(child, depth + 1, job, i)); return }
    const choice = item.choices?.[0]
    const message = choice?.delta ?? choice?.message ?? item.message ?? item
    const content = message.content ?? choice?.text ?? item.text ?? item.output_text ?? item.delta?.text
    if (typeof content === 'string') markdown += content
    else if (Array.isArray(content)) read(content, depth + 1)
    if (typeof message.reasoning_content === 'string') reasoning += message.reasoning_content
    if (item.error?.message) markdown += String(item.error.message)
    add(item.video_url, 'video')
    add(item.audio_url, 'audio')
    add(item.image_url?.url ?? item.image_url, 'image')
    add(item.cover_url, 'image')
    add(item.url, ['image','video','audio'].includes(item.type) ? item.type : undefined, job, index)
    if (typeof item.b64_json === 'string') add('data:image/png;base64,' + item.b64_json)
    for (const key of ['data','images','videos','audios','output','result']) {
      if (item[key] != null) read(item[key], depth + 1, typeof item.id === 'string' ? item.id : undefined)
    }
  }
  if (/text\/event-stream/i.test(mime)) {
    const events = text.replace(/\r\n?/g, '\n').split('\n\n')
    if (pending) events.pop()
    for (const event of events) {
      const data = event.split('\n').filter(s => s.startsWith('data:')).map(s => s.replace(/^data: ?/, '')).join('\n')
      if (!data || data.trim() === '[DONE]') continue
      try {
        const payload = JSON.parse(data)
        if (typeof payload === 'object') read(payload)
        else markdown += String(payload)
      } catch { markdown += data }
    }
  } else {
    try {
      const payload = JSON.parse(text)
      json = payload
      read(payload)
    } catch {
      if (!/text\/html/i.test(mime)) markdown = text
    }
  }
  markdown = markdown.replace(/(!?)\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi, (match, image, label, url) => {
    if (!image && !/^(video|audio|视频|音频)$/i.test(label)) return match
    add(url, /video|视频/i.test(label) ? 'video' : /audio|音频/i.test(label) ? 'audio' : 'image')
    return ''
  })
  return { markdown, reasoning, media, json }
}
