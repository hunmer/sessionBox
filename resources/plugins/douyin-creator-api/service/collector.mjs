import { setTimeout as wait } from 'node:timers/promises'
import { Session, Failure } from './sessionbox.mjs'
import { beijing, period, profile, benchmark, post, finishPosts, traffic } from './parsers.mjs'

function identity(user, expected) {
  const id = user?.user_profile?.unique_id, name = user?.user_profile?.nick_name
  if (!id || !name) throw new Failure('无法确认登录账号')
  if (expected && String(id) !== expected) throw new Failure('账号不匹配，已停止采集',409)
  return {id:String(id),name}
}

// 只对只读导航的响应缺失补载一次。接管、控制失败及账号不符直接中止。
async function load(s, path, keys, options = {}) {
  const capture = () => s.capture(() => s.go(path),['user',...keys],options)
  let batch
  try { batch = await capture() } catch (error) {
    if (error.status !== 504) throw error
    batch = await capture()
  }
  s.account = identity(batch.user,s.account?.id ?? options.account)
  return batch
}

async function stats(s, options, home, progress) {
  const {periods, warnings} = options
  const keys = periods.length ? ['works','fans'] : []
  if (options.profile) keys.push('profile')
  if (options.benchmark) keys.push('benchmark')
  if (!keys.length) return {}
  progress('读取数据中心')
  const batch = await load(s,'data-center/operation',keys)
  const result = {}
  if (options.benchmark) result.benchmark = benchmark(batch.benchmark)
  if (options.profile) result.profile = profile(batch.profile)
  if (periods.includes(7)) {
    const week = period(batch.works,batch.fans,7,home)
    result.week = week.summary
    result.daily = week.daily
    if (Object.keys(result.week.delta || {}).length !== 6) warnings.push('部分首页环比缺失或本期数不匹配')
  }
  if (periods.includes(30)) {
    progress('切换作品与粉丝近 30 天')
    const month = {}
    try {
      for (const [index,key] of ['works','fans'].entries()) {
        Object.assign(month,await s.capture(async () => {
          const switched = await s.script(
            "const opts=[...document.querySelectorAll('*')].filter(e=>!e.children.length&&e.textContent.trim()==='近30天'&&e.getClientRects().length);"+
            "if(opts.length!==2)return false;opts[params.index].click();return true",{index})
          if (!switched) throw new Failure('无法定位周期选项',504)
        },[key],{days:30}))
      }
      const {summary,daily} = period(month.works,month.fans,30)
      if (result.week && JSON.stringify(daily.slice(-7)) !== JSON.stringify(result.daily)) {
        throw new Failure('周月趋势不一致',504)
      }
      result.month = summary
      result.daily = daily
    } catch (error) {
      if (error.status !== 504 || !result.week) throw error
      warnings.push('未合并月报，'+error.message)
    }
  }
  return result
}

async function select(s, name, option = false) {
  for (let i=0;i<16;i++) {
    if (await s.script(
      "const selector=params.option?'[class*=select-option-text]':'[class*=select-selection-text]';"+
      "const el=[...document.querySelectorAll(selector)].find(e=>e.getClientRects().length&&e.innerText.trim()===params.name);"+
      "if(!el)return false;el.click();return true",{name,option})) return
    await wait(250)
  }
  throw new Failure('无法定位作品排序控件')
}

async function listPosts(s, all, progress) {
  progress('读取最新发布')
  let {list} = await load(s,'content/manage',['list'],{timeout:3200,optional:['list']})
  if (!list) {
    await select(s,'最新发布')
    await select(s,'最高播放',true)
    await wait(1600)
    await select(s,'最高播放')
    const first = await s.capture(() => select(s,'最新发布',true),['list'])
    list = first.list
  }
  const total = Number(list.total), cursors = new Set(['0']), rows = [], unavailable = new Set()
  for (;;) {
    if (!Number.isSafeInteger(total) || Number(list.total) !== total || !Array.isArray(list.items) ||
        ![true,false,1,0].includes(list.has_more)) throw new Failure('作品列表或总数异常')
    const kinds = new Map(list.aweme_list.map(meta => [String(meta.aweme_id),Number(meta.aweme_type)]))
    const page = list.items.map(item => {
      const kind = kinds.get(String(item.id))
      if (kind == null) throw new Failure('作品与类型未匹配')
      return post(item,kind)
    })
    rows.push(...page)
    progress('作品第 '+cursors.size+' 页 · '+rows.length+' / '+total)
    await wait(400)
    for (const row of page.filter(p => p.views === 0)) {
      const stamp = row.published.replace(/^(\d+)-(\d+)-(\d+)/,'$1年$2月$3日')
      const state = await s.script(String.raw`
        const card = [...document.querySelectorAll('[class*="creator-work-card-"]')].find(e=>e.innerText.includes(params.stamp))
        if (!card) return 'unknown'
        const lines = card.innerText.split('\n').map(x=>x.trim())
        const i = lines.indexOf('播放')
        if (i<0) return 'unknown'
        return lines.includes('私密') && lines[i+1]==='-' ? 'private' : 'ok'
      `,{stamp})
      if (state === 'unknown') throw new Failure('无法核对零播放作品的私密状态')
      if (state === 'private') unavailable.add(row.published)
    }
    if (!all || !list.has_more) return {...finishPosts(rows,total,unavailable,!list.has_more),pages:cursors.size}
    const cursor = String(list.max_cursor)
    if (!page.length || !/^\d+$/.test(cursor) || cursors.has(cursor) || cursors.size >= 500) {
      throw new Failure('分页未完成，游标异常或达到 500 页上限')
    }
    cursors.add(cursor)
    const next = await s.capture(async () => {
      const ok = await s.script("const el=document.querySelector('[class*=list-scroll]');"+
        "if(!el||el.scrollHeight<=el.clientHeight)return false;el.scrollTop=el.scrollHeight;return true")
      if (!ok) throw new Failure('无法滚动作品列表')
    },['list'],{cursor})
    list = next.list
  }
}

async function clickTab(s, label, published) {
  for (let i=0;i<20;i++) {
    const snapshot = await s.page()
    const ref = snapshot.match(new RegExp('(@\\S+) tab '+label))?.[1]
    const date = snapshot.match(/(\d{4})年(\d\d)月(\d\d)日 (\d\d:\d\d)/)
    if (ref && date) {
      if (date.slice(1,4).join('-')+' '+date[4] !== published) throw new Failure('详情发布时间不符')
      try { return await s.page({actions:[{op:'click',ref}],view:'none'}) }
      catch (error) { if (error.status !== 412) throw error }
    }
    await wait(300)
  }
  throw new Failure('无法定位'+label,504)
}

async function detail(s, id, mode, expected) {
  const {item,summary} = await load(s,'work-management/work-detail/'+id,['item','summary'],{id})
  const row = item.items.find(x => String(x.id) === id)
  if (!row) throw new Failure('作品 ID 不符')
  const published = beijing(Number(row.create_time)*1000)
  if (expected && published !== expected) throw new Failure('列表与详情发布时间不一致')
  if (mode === 'post') {
    const metrics = summary.item_list[0].summarize_data
    return {...post(row,Number(row.type) === 1 ? 2 : Number(row.type) === 8 ? 43 : 4),
      seconds:Number(metrics.play_avg_time)}
  }
  const [label,keys] = {
    traffic:['流量分析',['sources','search']], retention:['流量分析',['retention']],
    audience:['观众分析',['portrait','preferences']], keywords:['评论热词',['keywords']],
  }[mode]
  const batch = await s.capture(() => clickTab(s,label,published),keys,{id})
  if (mode === 'traffic') return traffic(row,batch)
  if (mode === 'retention') return {id,points:batch.retention.analysis_trend.current_item.map(({key,value}) => [key,value])}
  if (mode === 'keywords') return {id,words:batch.keywords.word_cloud_list.map(({word,rank,score}) => ({word,rank,score}))}
  const {age,province,gender,active} = batch.portrait
  const {audience_preference,audience_prefer_topic} = batch.preferences
  return {id,age,province,gender,active,audience_preference,audience_prefer_topic}
}

export async function collect(options, progress = () => {}) {
  const s = new Session()
  const {op,tabId,account,days,details} = options
  try {
    const tabs = await s.tabs()
    if (op === 'accounts') return {tabs}
    const targets = tabs.filter(t => !tabId || t.tabId === tabId)
    if (targets.length !== 1) throw new Failure('请打开创作者中心，多个标签时指定 tabId',409)
    progress('核对账号')
    await s.attach(targets[0].tabId)
    const week = options.periods?.includes(7)
    const {home} = await load(s,'home',week ? ['home'] : [],{account,optional:['home']})
    if (op === 'account') return s.account
    if (op === 'posts') return await listPosts(s,options.all,progress)
    if (options.id) return await detail(s,options.id,op)
    const warnings = []
    const output = await stats(s,{...options,warnings},home,progress)
    if (op === 'profile' || op === 'benchmark') return output[op]
    if (op === 'overview') return output[days === 7 ? 'week':'month']
    if (op === 'trends') return output.daily
    const result = {version:1,date:beijing().slice(0,10),account:s.account,...output,warnings}
    if (options.posts === 'all') {
      const {total,posts,excluded} = await listPosts(s,true,progress)
      if (excluded) warnings.push(excluded+' 条私密作品缺少指标，已排除，保留在 total')
      Object.assign(result,{total,posts,details:[]})
      const selected = new Set([...posts.slice(0,details.latest),...posts.toSorted((a,b) => b.gained-a.gained).slice(0,details.topGained)])
      let i = 0
      for (const row of selected) {
        progress('作品详情 '+(++i)+' / '+selected.size)
        try { result.details.push(await detail(s,row.id,'traffic',row.published)) }
        catch (error) {
          if (error.status !== 504) throw error
          warnings.push(row.id+' 详情未合并，'+error.message)
        }
      }
    }
    return result
  } finally { await s.close() }
}
