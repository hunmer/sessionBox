import forms from '../../_shared/http-forms.cjs'
import { fail } from './video.mjs'

const { text, int } = forms
const choice = (name, description, values) => text(name, description, { enum: values, default: values[0] })
const days = choice('days', '统计天数，1 为昨日', ['7', '30', '90', '1'])
const videoDays = choice('days', '统计天数，1 为昨日，all 为历史累计', [...days.enum, 'all'])
const periods = { 1: -1, 7: 0, 30: 1, 90: 2, all: 3 }
const groups = [['play', 'visitor', 'fan'], ['like', 'fav', 'coin'], ['dm', 'comment', 'share']]
const video = text('bvid', '稿件 BV 号', {
  required: true, options: { source: 'route', path: '/v1/analytics/archives', items: 'items', value: 'bvid', label: 'title' }
})

function bvid(params) {
  const value = params.get('bvid')
  if (!/^BV[0-9a-zA-Z]{10}$/.test(value)) fail(400, 'INVALID_BVID', '请选择自己的视频或传入完整 BV 号')
  return value
}

// 表单和服务端共用枚举，只将白名单内的值传给创作中心。
function route(description, fields, read) {
  return {
    description, fields,
    read(context) {
      const values = {}
      for (const field of fields) {
        if (!field.enum) continue
        const value = context.params.get(field.name) ?? field.default
        if (!field.enum.includes(value)) fail(400, 'INVALID_PARAMETER', field.name + ' 可选值为 ' + field.enum.join('、'))
        values[field.name] = value
      }
      return read(context, values)
    }
  }
}

async function overview({ get }, { days }) {
  const current = {}, previous = {}
  let log_date
  // 每个 tab 都含其他组的零值占位，不能直接展开合并。
  for (const [tab, keys] of groups.entries()) {
    const data = await get('v2/overview/stat/num', { period: periods[days], tab })
    if (tab && data.log_date !== log_date) fail(502, 'INCONSISTENT_DATE', '创作中心各组指标日期不同，请稍后重查')
    log_date = data.log_date
    for (const key of keys) {
      if (days === 'all' && key === 'visitor') continue
      current[key] = data[key]
      previous[key] = data[key + '_last']
    }
  }
  return { days, log_date, current, previous }
}

const reports = {
  overview: 'overview', play: 'play_analyze', fans: 'attention_analyze',
  archives: 'archive_analyze', top: 'high_play'
}
const archiveSections = {
  overview: 'archive_diagnose/overview', play: 'archive_diagnose/play_analyze',
  conversion: 'archive_diagnose/trans_fans_analyze', realtime: 'real_time_play_num'
}
const fanSections = { sources: 'v2/fans/stat/source', activity: 'fan/activeAnalyze', growth: 'v3/fans/stat/inc' }
const articleTypes = { view: 1, reply: 2, like: 3, coin: 4, fav: 5, share: 6 }

export const analytics = {
  overview: route('创作中心 · 核心数据概览', [videoDays], overview),
  trend: route('创作中心 · 核心指标趋势', [
    videoDays, choice('metric', '播放、访客、粉丝、点赞、收藏、投币、弹幕、评论、分享', groups.flat())
  ], async ({ get }, { days, metric }) => ({
    days, metric, data: await get('v2/overview/stat/graph', { period: periods[days], type: metric })
  })),
  report: route('创作中心 · 数据周报与月报', [
    choice('period', '周报、月报或近 30 天', ['week', 'month', '30d']),
    choice('section', '总览、播放、涨粉、投稿或高播稿件', Object.keys(reports))
  ], async ({ get }, { period, section }) => ({
    period, section, data: await get('v2/account_diagnose/' + reports[section], { period: { week: 0, month: 1, '30d': 2 }[period] })
  })),
  archives: route('创作中心 · 我的稿件与分 P', [
    int('pn', '页码', { min: 1, default: 1 }), int('ps', '每页数量', { min: 1, max: 20, default: 20 })
  ], async ({ get, page }) => {
    const { pn, ps } = page()
    const result = await get('archive/index', { pn, ps, scene: 'article_analysis' })
    const total = result.pager?.total ?? 0
    return { pn, ps, total, has_more: pn * ps < total, items: result.list || [] }
  }),
  compare: route('创作中心 · 近期稿件对比', [
    int('size', '稿件数', { min: 1, max: 10, default: 10 })
  ], async ({ get, params }) => {
    const size = Number(params.get('size') ?? 10)
    if (!Number.isInteger(size) || size < 1 || size > 10) fail(400, 'INVALID_SIZE', 'size 为 1 至 10 的整数')
    const result = await get('archive_diagnose/compare', { size })
    return { items: result.list || [] }
  }),
  archive: route('创作中心 · 单稿分析', [
    video, choice('section', '核心数据与观众画像、播放分析、转粉分析、实时播放量', Object.keys(archiveSections))
  ], async ({ get, params }, { section }) => {
    const bv = bvid(params)
    return { bvid: bv, section, data: await get(archiveSections[section], { bvid: bv }) }
  }),
  'archive/trend': route('创作中心 · 单稿趋势', [
    video, choice('metric', '播放或涨粉', ['play', 'fan'])
  ], async ({ get, params }, { metric }) => {
    const bv = bvid(params)
    return { bvid: bv, metric, data: await get('archive_diagnose/trend', { bvid: bv, type: metric }) }
  }),
  retention: route('创作中心 · 分 P 留存、完播与弹幕', [
    text('cid', '从我的稿件 videos 中获取分 P 的 cid', { required: true })
  ], async ({ get, params }) => {
    const cid = params.get('cid')
    if (!/^[1-9]\d{0,19}$/.test(cid)) fail(400, 'INVALID_CID', 'cid 必须是正整数字符串')
    return { cid, data: await get('v2/archive/analyze/graph', { cid }) }
  }),
  fans: route('创作中心 · 粉丝变化', [days], async ({ get }, { days }) => ({
    days, data: await get('v3/fans/stat/num', { period: periods[days] })
  })),
  'fans/trend': route('创作中心 · 粉丝趋势', [
    days, choice('metric', '总数、新增关注、取消关注或活跃粉丝', ['total', 'follow', 'unfollow', 'active'])
  ], async ({ get }, { days, metric }) => ({
    days, metric, data: await get('v3/fans/stat/graph', { period: periods[days], type: metric })
  })),
  'fans/profile': route('创作中心 · 粉丝画像', [
    choice('group', '全部、新增或取关粉丝', ['total', 'follow', 'unfollow'])
  ], async ({ get }, { group }) => ({
    group, data: await get('v3/fans/stat/portrayal', { type: group })
  })),
  'fans/analysis': route('创作中心 · 粉丝来源、活跃与涨粉分析', [
    choice('section', '来源、活跃或涨粉', Object.keys(fanSections))
  ], async ({ get }, { section }) => ({ section, data: await get(fanSections[section]) })),
  articles: route('创作中心 · 专栏数据', [
    choice('section', '概览、近 30 天趋势或来源稿件排行', ['overview', 'trend', 'rank']),
    choice('metric', '趋势和排行指标，浏览、评论、点赞、投币、收藏、分享', Object.keys(articleTypes))
  ], async ({ get, mid }, { section, metric }) => {
    if (section === 'overview') return { section, data: await get('article', { mid: await mid() }) }
    const path = section === 'trend' ? 'article/thirty' : 'article/rank'
    return { section, metric, data: await get(path, { type: articleTypes[metric] }) }
  }),
  income: route('创作中心 · 收益概览与趋势', [
    choice('days', '统计天数', ['30', '7']),
    choice('metric', '总收益或自定义充电', ['total', 'custom'])
  ], async ({ get }, { days, metric }) => {
    const period = periods[days]
    const summary = await get('v3/overview/elec/num', { period })
    const trend = await get('v3/overview/elec/graph', { period, typ: metric === 'total' ? 0 : 2 })
    return { days, metric, summary, trend: trend.list || [] }
  })
}
