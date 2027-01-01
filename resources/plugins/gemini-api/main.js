const { describe, info, text, page, prompt, model, format } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const forms = {
  'GET /v1/models': info('模型列表', text('refresh', '重新发现模型', { enum: ['0', '1'] }), page),
  'POST /v1/images/generations': info('生成图片', prompt, model, format, page),
  'POST /v1/images/edits': info('编辑图片', { name: 'image', type: 'file', required: true, description: '原图' },
    prompt, model, format, page)
}

const accountHosts = ['gemini.google.com', 'bard.google.com']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
