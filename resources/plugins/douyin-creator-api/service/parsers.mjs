import { Failure } from './sessionbox.mjs'

function number(value) {
  if (!['number','string'].includes(typeof value) || !String(value).trim() || !Number.isFinite(+value)) {
    throw new Failure('缺少有效数值')
  }
  return +value
}
const percent = v => +(number(v) * 100).toFixed(6)
export const beijing = (ms = Date.now()) => new Date(ms + 28800000).toISOString().slice(0,16).replace('T',' ')

const workFields = {count:'publish_cnt',views:'play_cnt',likes:'digg_cnt',comments:'comment_cnt',shares:'share_count',visits:'homepage_view_cnt'}
const fanFields = {followers:'total_fans_cnt',gained:'new_fans_cnt',lost:'cancel_fans_cnt',net:'net_fans_cnt',returning:'home_view_fans_cnt'}
const deltaFields = {views:'play',visits:'profile',likes:'digg',comments:'comment',shares:'share',net:'new_fans'}
const postFields = {views:'view_count',likes:'like_count',comments:'comment_count',shares:'share_count',saves:'favorite_count',gained:'subscribe_count'}

function ratios(target, data, fields) {
  for (const [key, field] of Object.entries(fields)) {
    if (data[field] != null && !['','-'].includes(data[field])) target[key] = percent(data[field])
  }
}

export function period(works, fans, days, home) {
  const summary = {days}, series = {}
  for (const [batch, fields] of [[works,workFields],[fans,fanFields]]) {
    const metrics = Object.fromEntries(batch.metrics.map(m => [m.english_metric_name,m]))
    for (const [key, field] of Object.entries(fields)) {
      const metric = metrics[field]
      summary[key] = number(metric?.metric_value)
      if (key === 'views' || key === 'net') {
        series[key] = new Map(metric.trends.map(t => [
          String(t.date_time).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'),number(t.value)
        ]))
        if (series[key].size !== days || metric.trends.length !== days ||
            [...series[key].values()].reduce((a,b) => a+b,0) !== summary[key]) throw new Failure('趋势与汇总不一致')
      }
    }
  }
  const values = Object.fromEntries(works.metrics.map(m => [m.english_metric_name,m.metric_value]))
  ratios(summary,values,{hold:'completion_rate_5s',skip:'bounce_rate_2s',cover:'cover_click_ratio'})
  if (values.avg_view_second != null) summary.seconds = number(values.avg_view_second)
  const dates = [...series.views.keys()].sort()
  const daily = dates.map((date,i) => {
    if (!series.net.has(date) || Date.parse(date) - Date.parse(dates[0]) !== i*86400000) {
      throw new Failure('作品与粉丝统计周期不一致')
    }
    return {date,views:series.views.get(date),net:series.net.get(date)}
  })
  if (summary.gained-summary.lost !== summary.net) throw new Failure('粉丝净增校验失败')
  summary.start = dates[0]
  summary.end = dates.at(-1)
  if (home) {
    summary.delta = {}
    for (const [key,field] of Object.entries(deltaFields)) {
      const row = home.data?.[field]
      if (row?.option_list?.map(x => x.date).sort().join() === dates.join() &&
          +row.current_count === summary[key] && row.last_period_incr != null) {
        summary.delta[key] = number(row.last_period_incr)
      }
    }
  }
  return {summary,daily}
}

export function profile(data) {
  const dist = field => data[field].map(x => [x.label,number(x.count)])
  return {
    ages:dist('age_distribution'), devices:dist('device_brand_distribution'), regions:dist('city_distribution'),
    interests:dist('fans_interest_distribution'),
    male:number(data.gender_distribution.find(x => ['male','男'].includes(x.label))?.count),
    active:number(data.active_levels.find(x => x.label.includes('重度'))?.count),
    keywords:data.fans_portrait.like_item_keyword.map(x => [x.name,number(x.value)]),
  }
}

export function benchmark({data}) {
  const labels = {PlayCnt:'播放量',Interact:'互动率',PlayFinishRatio:'完播率',PublishActivation:'作品数',NewFans:'粉丝净增'}
  return Object.entries(labels).map(([key,name]) => {
    const value = number(data[key].OwnValue), rank = number(data[key].AuthorRank)
    const display = ['Interact','PlayFinishRatio'].includes(key) ? +(value*100).toFixed(1)+'%'
      : value >= 10000 ? +(value/10000).toFixed(2)+'万' : String(value)
    return {name,display,direction:rank>=.5 ? '超过':'低于',pct:Math.round(Math.max(rank,1-rank)*100)}
  })
}

export function post(item, kind) {
  const id = String(item.id), metrics = item.metrics
  if (!/^\d{14,22}$/.test(id)) throw new Failure('作品 ID 异常')
  const row = {id,published:beijing(number(item.create_time)*1000),title:item.description?.trim() || '无作品描述',rounded:false}
  for (const [key,field] of Object.entries(postFields)) row[key] = number(metrics[field])
  if (kind === 4) {
    row.type = '视频'
    ratios(row,metrics,{finish:'completion_rate',skip:'bounce_rate_2s',watch:'avg_view_proportion'})
  } else if ([2,42].includes(kind)) {
    row.type = '图文'
    ratios(row,metrics,{swipe:'bounce_rate_2s'})
  }
  ratios(row,metrics,{cover:'cover_click_rate'})
  return row
}

export function finishPosts(rows, total, unavailable, complete = true) {
  const unique = [...new Map(rows.map(row => [row.id,row])).values()]
  if (complete && unique.length !== total) throw new Failure('分页去重数与后台总数不符')
  if (new Set(unique.map(p => p.published)).size !== unique.length) throw new Failure('存在同分钟发布的多条作品，请人工核对')
  const posts = unique.filter(row => !unavailable.has(row.published))
  return {total,posts,complete,received:unique.length,excluded:unique.length-posts.length}
}

const channels = {homepage_hot:'推荐页',homepage:'个人主页',message:'消息页',follow:'关注页',
  familiar:'朋友页',search:'搜索',other:'其他',yumme_vv_all:'精选App'}

export function traffic(item, batch) {
  const {metrics} = item
  const result = {id:String(item.id),published:beijing(number(item.create_time)*1000)}
  if (metrics.completion_rate_5s != null) result.hold = percent(metrics.completion_rate_5s)
  if (metrics.avg_view_second != null) result.seconds = number(metrics.avg_view_second)
  const sources = batch.sources.play_source
  result.sources = sources.map(s => {
    const multi = sources.some(x => x.key === s.key && x.app_id !== s.app_id)
    return [(channels[s.key] ?? s.key)+(multi ? '（'+s.app_id+'）':''),percent(s.value)]
  }).sort((a,b) => b[1]-a[1])
  const terms = key => batch.search[key].map(x => [x.keyword,percent(x.percent)])
  result.search = terms('show_from')
  result.after = terms('inspire_search')
  return result
}
