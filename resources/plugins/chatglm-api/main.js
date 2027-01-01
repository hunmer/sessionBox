const { describe, info, text, bool, messages, prompt, size, page } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.js')

const forms = {
  'GET /health': info('健康检查', page),
  'POST /v1/chat/completions': info('对话', page, messages,
    text('model', '模型', { default: 'glm-5.3-flash' }), bool('stream', '流式响应', false),
    bool('is_networking', '联网搜索', false), text('conversation_id', '会话 ID')),
  'POST /v1/images/generations': info('生成图片', page, prompt, size, text('style', '画面风格'), text('scene', '场景')),
  'POST /v1/images/edits': info('编辑图片', page, { name: 'image', type: 'file', required: true, description: '原图' },
    prompt, text('aspect_ratio', '宽高比', { example: '1:1' }), text('conversation_id', '会话 ID'))
}

const accountHosts = ['chatglm.cn']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
