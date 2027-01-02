import { createHash } from 'node:crypto'

export function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code })
}

// FavAPI 的 WBI 参数顺序。只需用于生成 32 字符密钥的前 32 项。
const order = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13
]

export function signed(nav, params) {
  const stem = url => url?.split('/').pop().split('.')[0] || ''
  const raw = stem(nav.wbi_img?.img_url) + stem(nav.wbi_img?.sub_url)
  if (raw.length !== 64) fail(502, 'WBI_MISSING', 'B 站未返回有效的 WBI 参数')
  const key = order.map(i => raw[i]).join('')
  const query = new URLSearchParams({ ...params, wts: Math.floor(Date.now() / 1000) })
  query.sort()
  const w_rid = createHash('md5').update(query.toString() + key).digest('hex')
  return { ...Object.fromEntries(query), w_rid }
}

const http = url => typeof url === 'string' && /^https?:\/\//i.test(url)
const streamUrl = item => item.baseUrl || item.base_url
const codecRank = stream => ({ avc1: 0, hev1: 1, hvc1: 2, av01: 3 })[stream.codecs?.split('.')[0]] ?? 4

function links(mp4, dash) {
  const result = []
  const seen = new Set()
  for (const segment of mp4.durl || []) {
    for (const url of [segment.url, ...(segment.backup_url || [])]) {
      if (!http(url) || seen.has(url)) continue
      seen.add(url)
      result.push({ kind: 'video', url, quality: mp4.quality, size: segment.size, order: segment.order })
    }
  }
  const audio = (dash?.audio || []).filter(a => http(streamUrl(a))).sort((a, b) => b.bandwidth - a.bandwidth)[0]
  const videos = (dash?.video || []).filter(v => http(streamUrl(v)))
    .sort((a, b) => b.id - a.id || codecRank(a) - codecRank(b))
  const qualities = new Set()
  for (const video of videos) {
    if (qualities.has(video.id)) continue
    qualities.add(video.id)
    result.push({
      kind: 'dash', quality: video.id, url: streamUrl(video), audio_url: audio ? streamUrl(audio) : null,
      width: video.width, height: video.height, codecs: video.codecs
    })
  }
  return result
}

export async function videoDetail(request, params) {
  const bvid = params.get('bvid')
  const page = Number(params.get('page') ?? 1)
  if (!/^BV[0-9a-zA-Z]{10}$/.test(bvid)) fail(400, 'INVALID_BVID', '请提供完整的 BV 号')
  if (!Number.isInteger(page) || page < 1) fail(400, 'INVALID_PAGE', '分 P 页码从 1 开始')
  const view = await request('web-interface/view', { bvid })
  const pages = (view.pages || []).map(p => ({ page: p.page, title: p.part, cid: String(p.cid || '') }))
  if (page > (pages.length || 1)) fail(400, 'INVALID_PAGE', '分 P 页码超出范围')
  const cid = pages[page - 1]?.cid ?? String(view.cid || '')
  if (!cid) fail(502, 'CID_MISSING', '视频缺少 cid')
  const nav = await request.nav()
  const play = (fnval, qn) => request('player/wbi/playurl', signed(nav, {
    bvid, cid, qn, fnval, fnver: 0, fourk: 1, ...(fnval === 1 && { platform: 'html5', high_quality: 1 })
  }))
  let mp4 = await play(1, 64)
  if (!mp4.durl?.length) mp4 = await play(1, 16)
  // DASH 是可选的高画质流，访问受限时仍可返回已有的 MP4。
  const extra = await play(16, 64).catch(error => {
    if (!mp4.durl?.length || error.code === 'WRONG_PAGE') throw error
    return null
  })
  const media = links(mp4, extra?.dash)
  if (!media.length) fail(502, 'NO_LINKS', '未获取到播放地址，请检查视频可见性和账号权限')
  return {
    bvid, aid: String(view.aid || ''), title: view.title, description: view.desc, cover_url: view.pic,
    author_id: String(view.owner?.mid || ''), author_name: view.owner?.name, duration: view.duration,
    pub_date: view.pubdate, statistics: view.stat, page, cid, pages, links: media
  }
}
