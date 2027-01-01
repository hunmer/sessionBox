import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../server.mjs'
import { parseBody, readPages } from '../sessionbox.mjs'
import { post, period, finishPosts } from '../parsers.mjs'

test('分段读取并保留大整数，按 UTF-16 长度推进', async () => {
  const body = '{"name":"🌲","id":7716528017753083023}'
  const value = await readPages(offset => ({ offset, body: body.slice(offset, offset + 5), total: body.length }))
  assert.equal(value.id, '7716528017753083023')
  assert.throws(() => parseBody('{"status_code":1001}'))
  await assert.rejects(readPages(() => ({ offset:0, total:5, body:'' })))
})

test('按日期合并趋势、校验汇总并转换百分比', () => {
  const series = [1,2,3,4,5,6,7].map(i => ({date_time:'2027010'+i,value:i}))
  const make = (names, reverse) => ({ metrics: names.split(' ').map(english_metric_name => ({
    english_metric_name, metric_value:english_metric_name === 'cancel_fans_cnt' ? 0 : english_metric_name === 'completion_rate_5s' ? .33 : 28,
    trends:reverse ? series.toReversed() : series
  })) })
  const works = make('publish_cnt play_cnt digg_cnt comment_cnt share_count homepage_view_cnt completion_rate_5s bounce_rate_2s cover_click_ratio avg_view_second')
  const fans = make('total_fans_cnt new_fans_cnt cancel_fans_cnt net_fans_cnt home_view_fans_cnt', true)
  const { summary, daily } = period(works, fans, 7)
  assert.equal(summary.hold,33)
  assert.deepEqual(daily[0],{date:'2027-01-01',views:1,net:1})
  series[1].value++
  assert.throws(() => period(works, fans, 7))
})

test('保留零播放和长图文，排除明确私密，拒绝分页缺口', () => {
  const metrics = Object.fromEntries('view_count like_count comment_count share_count favorite_count subscribe_count'.split(' ').map(k=>[k,'0']))
  const row = post({ id:'7716528017753083023', type:8, create_time:'1704067200', metrics })
  assert.equal(row.published,'2024-01-01 08:00')
  assert.equal(row.type,undefined)
  assert.equal(finishPosts([row],1,new Set()).posts.length,1)
  assert.equal(finishPosts([row],1,new Set([row.published])).posts.length,0)
  assert.throws(() => finishPosts([row],2,new Set()))
})

test('demo、鉴权、输入校验、任务互斥和读取结果', async t => {
  let done
  const server = createServer({ token:'test', run: async (options, progress) => {
    progress('正在采集')
    await new Promise(resolve => {done=resolve})
    return { version:1 }
  } })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => server.close())
  const base = 'http://127.0.0.1:'+server.address().port
  const api = (path,body,headers={}) => fetch(base+path, {method:body?'POST':'GET',headers:{Authorization:'Bearer test','Content-Type':'application/json',...headers},body:JSON.stringify(body)})
  assert.match(await (await fetch(base+'/')).text(),/抖音创作者/)
  assert.equal((await fetch(base+'/v1/accounts')).status,401)
  assert.equal((await api('/v1/accounts',undefined,{Origin:'https://example.org'})).status,403)
  assert.equal((await api('/v1/overview?days=10')).status,400)
  assert.equal((await api('/v1/collect',{url:'http://example.org'})).status,400)
  const start = await api('/v1/collect',{})
  assert.equal(start.status,202)
  const {id} = await start.json()
  assert.equal((await api('/v1/account')).status,409)
  done()
  const status = await (await api('/v1/jobs/'+id)).json()
  assert.equal(status.status,'succeeded')
  assert.equal(status.result.version,1)
})

test('只读目标作品、指定主机和游标的响应，排除预取和旧页', async () => {
  const { Session } = await import('../sessionbox.mjs')
  const session = new Session()
  const list = '/janus/douyin/creator/pc/work_list?status=0&scene=star_atlas&'
  const traffic = '/janus/douyin/creator/data/item/play/source?item_id='
  const id = '7716528017753083023'
  const items = [
    list+'count=1&max_cursor=12',list+'count=12&max_cursor=0',traffic+'1111111111111111111',
    list+'count=12&max_cursor=12',traffic+id,list+'count=12&max_cursor=12'
  ].map((path,i) => ({url:(i===3?'https://example.org':'https://creator.douyin.com')+path,
    type:'XHR',method:'GET',requestId:String(i),status:200,finished:true}))
  const calls = []
  session.net = async (op, args) => {
    calls.push(op)
    if (op==='list') return {items,total:items.length}
    if (op==='body') {
      const body = JSON.stringify({n:args.requestId})
      return {body,total:body.length,offset:0}
    }
  }
  const batch = await session.capture(() => calls.push('action'),['list','sources'],{cursor:'12',id})
  assert.deepEqual(batch,{list:{n:'5'},sources:{n:'4'}})
  assert.deepEqual(calls,['clear','action','list','body','body'])
})

test('用户接管后只释放 MCP 会话，不再导航或点击', async () => {
  const { Session } = await import('../sessionbox.mjs')
  const session = Object.assign(new Session(),{space:'s1',sid:'test',started:true,current:'home',initial:'dashboard'})
  const calls = []
  session.request = async (method,args) => {
    calls.push([method,args?.arguments?.op])
    return {content:[{text:JSON.stringify([{space:'s1',control:'user'}])}]}
  }
  await session.close()
  assert.deepEqual(calls,[['tools/call','list'],[undefined,undefined]])
})

test('路由传递周期、长 ID 与采集选项，任务错误不外泄', async t => {
  const server = createServer({token:'',run:async opts => {
    if (opts.op==='collect' && opts.async) throw Error('private response')
    return opts
  }})
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => server.close())
  const api = async (path, body) => (await fetch('http://127.0.0.1:'+server.address().port+'/v1/'+path,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  })).json()
  assert.deepEqual((await api('trends?days=30')).periods,[30])
  assert.equal((await api('fans/profile')).profile,true)
  assert.equal((await api('posts?all=true')).all,true)
  const id = '7716528017753083023'
  for (const mode of ['traffic','retention','audience','keywords']) {
    const args = await api('posts/'+id+'/'+mode)
    assert.equal(args.id,id)
    assert.equal(args.op,mode)
  }
  const opts = await api('collect',{async:false,periods:[7],details:{latest:2,topGained:1}})
  assert.deepEqual(opts.details,{latest:2,topGained:1})
  const job = await api('collect',{})
  const result = await api('jobs/'+job.id)
  assert.equal(result.status,'failed')
  assert.doesNotMatch(result.error,/private response/)
})
