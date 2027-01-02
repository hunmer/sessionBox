const httpUrl = url => typeof url === 'string' && /^https?:\/\//i.test(url)
const firstUrl = (...sources) => sources.flatMap(source => source?.url_list || []).find(httpUrl) || null

export function profile(user) {
  return {
    uid: String(user.uid || ''), sec_uid: user.sec_uid, unique_id: user.unique_id,
    nickname: user.nickname, signature: user.signature,
    avatar_url: firstUrl(user.avatar_168x168, user.avatar_300x300, user.avatar_larger),
    follower_count: user.follower_count, following_count: user.following_count,
    aweme_count: user.aweme_count, is_top: Boolean(user.is_top)
  }
}

function work(item) {
  const author = item.author || {}
  const video = item.video || {}
  const description = item.desc?.trim() || ''
  const statistics = {}
  for (const key of ['digg_count', 'comment_count', 'share_count', 'collect_count', 'play_count']) {
    statistics[key] = item.statistics?.[key] ?? null
  }
  return {
    aweme_id: String(item.aweme_id), aweme_type: item.aweme_type, user_digged: item.user_digged,
    title: description.split(/\r?\n/, 1)[0].slice(0, 120), description,
    author_id: author.sec_uid || author.uid, author_name: author.nickname,
    cover_url: firstUrl(video.cover, video.origin_cover, video.ai_dynamic_cover, video.dynamic_cover),
    duration: video.duration, statistics, create_time: item.create_time,
    collect_time: item.collect_time || item.collected_at || item.collect_date || null
  }
}

export function listResult(kind, data, cursor) {
  const watch = kind === 'watchlater'
  const following = kind === 'following'
  const rows = (following ? data.followings : watch ? data.items : data.aweme_list) || []
  const items = following
    ? rows.filter(row => row?.sec_uid).map(profile)
    : rows.filter(row => row?.aweme_id).map(work)
  // 稍后再看通常返回下一页游标。仅在缺失或回显当前偏移时按原始条目数推进。
  const next = watch ? (data.offset == null || String(data.offset) === cursor ? Number(cursor) + rows.length : data.offset)
    : following ? data.offset : kind === 'favorites' ? data.cursor : data.max_cursor
  return {
    items, cursor: String(next ?? 0), has_more: Boolean(Number(data.has_more)),
    total: (watch ? data.list_num : data.total) ?? 0,
    ...(watch ? { invalid_count: data.invalid_item_ids?.length ?? 0 } : {})
  }
}

export function detail(item) {
  const links = []
  if (item.images?.length || item.aweme_type === 68) {
    for (const image of item.images || []) {
      const url = image.download_url_list?.find(httpUrl) || firstUrl(image)
      if (url) links.push({ type: 'image', url, width: image.width, height: image.height })
    }
  } else {
    const seen = new Set()
    const video = item.video || {}
    for (const source of [{ play_addr: video.play_addr }, ...(video.bit_rate || [])]) {
      const addr = source.play_addr
      for (const url of addr?.url_list || []) {
        if (!httpUrl(url) || seen.has(url)) continue
        seen.add(url)
        links.push({
          type: 'video', url, label: source.gear_name || '默认画质',
          width: addr.width, height: addr.height, size: addr.data_size
        })
      }
    }
  }
  return { ...work(item), data: links }
}
