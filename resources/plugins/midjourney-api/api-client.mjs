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

  try {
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
      ...args.payload, channelId: 'singleplayer_' + id, projectId: null,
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
