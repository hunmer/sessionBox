// 文件型插件页面共用。账号事件只更新上下文，不重新初始化表单。
let sessionPage = new URLSearchParams(location.search).get('sessionPage') || ''
let accountRevision = 0

function onAccountChange(refresh) {
  window.addEventListener('sessionbox:account-change', ({ detail }) => {
    if (typeof detail !== 'string' || detail === sessionPage) return
    sessionPage = detail
    accountRevision++
    refresh()
  })
}

async function refreshModels(select, fetchModels, render) {
  const revision = accountRevision
  select.disabled = true
  try {
    const models = await fetchModels()
    if (revision !== accountRevision) return
    if (!Array.isArray(models)) throw Error('模型列表无效')
    const previous = select.value
    select.replaceChildren()
    render(models)
    if (previous) {
      select.value = previous
      if (!select.value) select.prepend(new Option('原模型不可用，请重新选择', '', false, true))
    }
    select.title = ''
  } catch (error) {
    if (revision === accountRevision) select.title = '模型加载失败：' + error.message
  } finally {
    if (revision === accountRevision) select.disabled = false
  }
}
