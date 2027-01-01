const $ = id => document.getElementById(id)
let downloadName
async function api(path, body) {
  const headers = {}
  if ($('token').value) headers.Authorization = 'Bearer '+$('token').value
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch('./'+path,{headers,method:body ? 'POST':'GET',body:JSON.stringify(body)})
  const data = await res.json()
  if (!res.ok) throw Error(data.error || 'HTTP '+res.status)
  return data
}

function status(text, error=false) {
  $('state').textContent = text
  $('state').className = error ? 'error':''
}

function setup() {
  const op = $('endpoint').value
  const item = op.startsWith('posts/')
  const batch = op === 'collect'
  $('period').hidden = !['overview','trends'].includes(op)
  $('range').hidden = op !== 'posts'
  $('item').hidden = !item
  $('batch').hidden = !batch
  const params = {}
  if ($('tab').value) params.tabId = $('tab').value
  if ($('account').value.trim()) params.account = $('account').value.trim()
  if (!$('period').hidden) params.days = $('days').value
  if (op === 'posts') params.all = $('all').value
  const slug = item ? ['posts',$('post').value.trim() || '{id}',op.split('/')[1]].filter(Boolean).join('/') : op
  const path = 'v1/'+slug+(batch || !Object.keys(params).length ? '' : '?'+new URLSearchParams(params))
  $('route').textContent = '/'+path
  $('method').textContent = batch ? 'POST':'GET'
  $('run').textContent = batch ? '开始采集':'发送请求'
  const body = batch ? {...params,details:{latest:+$('latest').value,topGained:+$('top').value}} : undefined
  return {path,body,item}
}

async function refresh() {
  try {
    const health = await api('health')
    $('health').textContent = health.busy ? '服务忙碌':'服务在线'
    $('auth').hidden = !health.auth
    if (health.auth && !$('token').value) return status('输入插件令牌后刷新')
    const {tabs} = await api('v1/accounts')
    $('tab').replaceChildren(new Option('自动匹配唯一标签',''))
    for (const t of tabs) $('tab').add(new Option(t.title+' · '+t.tabId.slice(0,8),t.tabId))
    if (tabs.length === 1) $('tab').value = tabs[0].tabId
    setup()
    status(tabs.length ? '已找到 '+tabs.length+' 个标签页':'请先打开创作者中心')
  } catch (error) { status(error.message,true) }
}

$('run').onclick = async () => {
  const {path,body,item} = setup()
  if (item && !/^\d{14,22}$/.test($('post').value.trim())) return status('请输入完整的数字作品 ID',true)
  document.querySelectorAll('aside input,aside select,button').forEach(el => el.disabled=true)
  const start = Date.now()
  const tick = setInterval(() => $('time').textContent = Math.floor((Date.now()-start)/1000)+' 秒',500)
  try {
    status('正在读取标签页')
    $('output').textContent = '请求中…'
    let data = await api(path,body)
    if (body) {
      while (data.status === 'running') {
        status(data.progress)
        $('output').textContent = JSON.stringify(data,null,2)
        await new Promise(resolve => setTimeout(resolve,1200))
        data = await api('v1/jobs/'+data.id)
      }
      if (data.status !== 'succeeded') throw Error(data.error || '采集失败')
      data = data.result
    }
    $('output').textContent = JSON.stringify(data,null,2)
    downloadName = body ? 'douyin-v1.json':'douyin-'+$('endpoint').value.replace('/','-')+'.json'
    $('copy').disabled = $('download').disabled = false
    status(body ? '完成 · '+data.posts.length+' 条作品 · '+data.warnings.length+' 条提示':'请求成功')
  } catch (error) {
    $('output').textContent = JSON.stringify({error:error.message},null,2)
    status(error.message,true)
  } finally {
    clearInterval(tick)
    $('time').textContent = ((Date.now()-start)/1000).toFixed(1)+' 秒'
    document.querySelectorAll('aside input,aside select,aside button').forEach(el => el.disabled=false)
  }
}
$('download').onclick = () => {
  const link = document.createElement('a')
  link.download = downloadName
  link.href = URL.createObjectURL(new Blob([$('output').textContent],{type:'application/json'}))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href),1000)
}
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('output').textContent); status('已复制 JSON') }
  catch { status('剪贴板不可用，请手动复制',true) }
}
$('refresh').onclick = refresh
document.querySelector('aside').oninput = setup
setup()
refresh()
