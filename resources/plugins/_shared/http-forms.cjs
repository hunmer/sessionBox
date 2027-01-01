// 只为实际挂载的路由提供说明。插件可以按路由覆盖，也可以直接返回 { handler, description, params }。
const text = (name, description, extra) => ({ name, description, type: 'string', ...extra })
const int = (name, description, extra) => ({ name, description, type: 'integer', ...extra })
const bool = (name, description, value) => ({ name, description, type: 'boolean', default: value })
const info = (description, ...params) => ({ description, params })
const page = text('x-session-page', '账号页面', { in: 'header' })
const model = text('model', '模型')
const prompt = text('prompt', '提示词', { required: true, example: '清晨湖畔的松林，薄雾与日光' })
const size = text('size', '尺寸', { example: '1024x1024' })
const format = text('response_format', '响应格式', { enum: ['url', 'b64_json'] })
const count = int('n', '图片数量', { min: 1, default: 1 })
const messages = {
  name: 'messages', description: '对话消息', type: 'array', required: true,
  example: [{ role: 'user', content: '你好，请用一句话介绍自己。' }],
  items: { type: 'object', fields: [
    text('role', '角色', { enum: ['user', 'assistant', 'system'], default: 'user', required: true }),
    text('content', '内容', { required: true })
  ] }
}
const common = {
  'GET /': info('插件主页'),
  'GET /health': info('健康检查'),
  'GET /v1/models': info('模型列表'),
  'GET /v1/sessionbox/pages': info('账号页面列表'),
  'GET /v1/sessionbox/account': info('账号信息', page),
  'POST /v1/sessionbox/refresh': info('刷新凭据缓存'),
  'GET /v1/admin/logs': info('查看日志', int('lines', '行数', { default: 100, min: 1, max: 1000 })),
  'GET /v1/files/:id': info('下载文件'),
  'GET /v1/tasks': info('任务列表', int('limit', '返回数量', { default: 10, min: 1 }), page),
  'GET /v1/tasks/:id': info('查询任务', page),
  'POST /v1/token/receive': info('领取积分', page),
  'POST /v1/chat/completions': info('对话', messages, model, bool('stream', '流式响应', false), page),
  'POST /v1/images/generations': info('生成图片', prompt, model, size, count, format, page),
  'POST /v1/images/edits': info('编辑图片', { name: 'image', type: 'file', required: true, description: '原图' }, prompt, model, size, format, page),
  'POST /v1/images/compositions': info('图片合成', prompt,
    { name: 'images', type: 'array', description: '参考图 URL', required: true }, model, size, page),
  'POST /v1/videos/generations': info('生成视频', prompt, model, page),
  'GET /v1/videos/status': info('视频状态', text('conversation_id', '会话 ID', { required: true }), page),
  'POST /v1/video/generations': info('生成视频', prompt, model, text('ratio', '宽高比', { example: '16:9' }), page),
  'POST /v1/audio/generations': info('生成音频', prompt, model, page),
  'POST /v1/audio/speech': info('语音合成', text('input', '朗读文本', { required: true, example: '你好，世界' }), model, page),
  'POST /v1/files': info('上传文件', text('filename', '文件名'), text('content_base64', 'Base64 文件内容', { required: true }), page)
}

function dynamicFields(key, params, hosts) {
  const kind = key.includes('/images/') ? 'image' : key.includes('/video') ? 'video'
    : key.includes('/audio/') ? 'audio' : 'chat'
  return params.map(field => {
    if (field.options) return field
    if (field.name === 'model') {
      return { ...field, description: '模型', options: { source: 'route', path: '/v1/models', kind } }
    }
    if (hosts?.length && ['x-session-page', 'page_id'].includes(field.name)) {
      return { ...field, description: '账号页面', options: { source: 'pages', hosts } }
    }
    return field
  }).sort((a, b) => Number(!!b.options) - Number(!!a.options) ||
    Number(b.options?.source === 'pages') - Number(a.options?.source === 'pages'))
}

function describe(routes, overrides = {}, hosts) {
  return Object.fromEntries(Object.entries(routes).map(([key, handler]) => {
    const schema = overrides[key] || common[key]
    if (typeof handler !== 'function' || !schema) return [key, handler]
    const path = [...key.matchAll(/\/:([\w-]+)/g)].map(([, name]) =>
      name === 'index' ? int(name, '图片序号', { in: 'path', min: 0, max: 3, default: 0 }) :
        text(name, 'ID', { in: 'path', required: true }))
    return [key, { handler, ...schema, params: dynamicFields(key, [...path, ...schema.params], hosts) }]
  }))
}
module.exports = { dynamicFields, describe, info, text, int, bool, messages, prompt, page, model, size, count, format }
