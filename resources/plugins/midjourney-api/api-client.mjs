// 整个函数由 SessionBox 在选中页面执行，仅传回业务数据。
export async function pageRequest(action, args) {
  if (location.origin !== 'https://www.midjourney.com' || location.pathname.startsWith('/auth/'))
    return { status: 401 }

  const headers = { 'Content-Type': 'application/json', 'X-CSRF-Protection': '1' }
  async function request(path, body) {
    const response = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET', credentials: 'include', headers,
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000)
    })
    if (!response.ok) throw { status: response.status }
    return response.json()
  }

  async function upload(blob) {
    const form = new FormData()
    form.append('file', blob, 'image.' + blob.type.split('/')[1])
    const res = await fetch('/api/storage-upload-file?source=editor', {
      method: 'POST', body: form, headers: { 'X-CSRF-Protection': '1' }, signal: AbortSignal.timeout(120000)
    })
    if (!res.ok) throw { status: res.status }
    const { shortUrl } = await res.json()
    if (!shortUrl) throw { status: 502 }
    return shortUrl
  }

  function canvasJob(prompt, version, width, height, url, masked) {
    const gcd = (a, b) => b ? gcd(b, a % b) : a
    const divisor = gcd(width, height)
    const model = version === 'niji 8' ? '--niji 8' : version === '8.1' ? '--v 8.1' : '--v 8.2'
    const text = prompt.replace(/(?:^|\s+)--(?:ar|aspect|v|version|niji|seed|stop|q|quality|ev|edit)\s+\S+/gi, '')
      .replace(/(?:^|\s+)--(?:tile|draft|preview)\b/gi, '').trim()
    return { t: 'edit_diffusion', editorPageRequest: true, parentJob: null, imageWasEdited: masked || null,
      prompt: `${text} ${model} --ar ${width / divisor}:${height / divisor} --edit ${url}` }
  }

  async function sourceImage(id, index, preview = false) {
    const url = `https://cdn.midjourney.com/${id}/0_${index}${preview ? '_640_N.webp' : '.png'}`
    // 与 Imagine 一样先展示图片，再以 CORS 模式读取画布像素。
    const original = new Image()
    original.src = url
    await original.decode()
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.src = url
    await image.decode()
    return image
  }

  async function prepare(payload) {
    if (!['canvas', 'outpaint', 'pan'].includes(payload.t)) return payload
    const { id, index, newPrompt } = payload
    const versionOf = text => text?.match(/--(?:v|version)\s+([\d.]+)/i)?.[1] ||
      (/--niji\s+8\b/i.test(text) ? 'niji 8' : null)
    let version = versionOf(newPrompt)
    if (payload.t === 'canvas')
      return canvasJob(newPrompt, version, payload.width, payload.height, payload.url, payload.masked)
    if (!version) {
      const jobs = await request('job-status', { jobIds: [id], _frontend_source: 'useJobSubmitter_fetchJobStatus' })
      version = versionOf(jobs.find(j => j.id === id)?.full_command)
    }
    if (!['8.1', '8.2', '9', '9.0', 'niji 8'].includes(version)) return payload
    const image = await sourceImage(id, index)
    const w = image.naturalWidth, h = image.naturalHeight
    const zoom = payload.t === 'outpaint' ? (150 - payload.zoomFactor) / 50 : 1
    const extra = payload.fraction || 0
    const horizontal = payload.direction === 1 || payload.direction === 3
    const fw = w * (zoom + (horizontal ? extra : 0)), fh = h * (zoom + (horizontal ? 0 : extra))
    const hd = /--hd\b/.test(newPrompt)
    if (hd && Math.max(fw, fh) > 4 * Math.min(fw, fh)) throw { status: 400 }
    const scale = Math.min((hd ? 2048 : 1024) / Math.sqrt(fw * fh), 4096 / Math.max(fw, fh))
    const frame = document.createElement('canvas')
    frame.width = Math.max(16, Math.round(fw * scale / 16) * 16)
    frame.height = Math.max(16, Math.round(fh * scale / 16) * 16)
    const ratio = Math.min(frame.width / fw, frame.height / fh)
    const dx = frame.width - w * ratio, dy = frame.height - h * ratio
    const x = payload.direction === 3 ? dx : payload.direction === 1 ? 0 : dx / 2
    const y = payload.direction === 2 ? dy : payload.direction === 0 ? 0 : dy / 2
    frame.getContext('2d').drawImage(image, x, y, w * ratio, h * ratio)
    const url = await upload(await new Promise(resolve => frame.toBlob(resolve)))
    return canvasJob(newPrompt, version, frame.width, frame.height, url, true)
  }

  try {
    if (action === 'file') {
      const image = await sourceImage(args.id, args.index, args.preview)
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
      return { image: canvas.toDataURL(args.preview ? 'image/webp' : 'image/png', 0.92) }
    }
    if (action === 'upload') {
      const [prefix, encoded] = args.image.split(',')
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
      const blob = new Blob([bytes], { type: prefix.slice(5, -7) })
      const bitmap = await createImageBitmap(blob).catch(() => null)
      if (!bitmap) return { status: 400 }
      const { width, height } = bitmap
      bitmap.close()
      return { url: await upload(blob), width, height }
    }
    if (action === 'status') {
      const jobs = await request('job-status', { jobIds: [args.id], _frontend_source: 'useJobSubmitter_fetchJobStatus' })
      return { job: jobs.find(job => job.id === args.id) }
    }
    const viewer = doc => JSON.parse(doc.getElementById('initialProps')?.textContent || '{}').initialUserInfo
    let user = viewer(document)
    // 站内登录后，首屏数据可能仍为 anonymous。
    if (user?.status !== 'authenticated') {
      const response = await fetch('/imagine', { signal: AbortSignal.timeout(15000) })
      user = viewer(new DOMParser().parseFromString(await response.text(), 'text/html'))
    }
    const id = user?.firebase?.id
    if (!id || user.status !== 'authenticated') return { status: 401 }
    if (action === 'history') {
      const query = new URLSearchParams({ user_id: id, page_size: String(args.limit) })
      const { data } = await request('imagine?' + query)
      return { jobs: data }
    }
    const { speed, visibility } = await request('user-gen_settings')
    if (!speed || !['public', 'stealth'].includes(visibility)) return { status: 502 }
    const result = await request('submit-jobs', {
      ...await prepare(args.payload), channelId: 'singleplayer_' + id, projectId: null,
      f: { mode: args.speed || speed, private: visibility === 'stealth' },
      metadata: { isMobile: false, imagePrompts: args.images || 0, imageReferences: args.styles || 0,
        characterReferences: args.characters || 0, depthReferences: 0, lightboxOpen: false }
    })
    return { id: result.success?.[0]?.job_id, failure: result.failure?.[0]?.error?.type || result.failure?.[0]?.type }
  } catch (error) {
    return { status: error.status || 502 }
  }
}

export function imageUrls(job, n) {
  if (job.event_type?.startsWith('video') || !Number.isInteger(job.batch_size)) return []
  return Array.from({ length: Math.min(job.batch_size, n ?? job.batch_size) },
    (_, i) => ({ url: `https://cdn.midjourney.com/${job.id}/0_${i}.png` }))
}
