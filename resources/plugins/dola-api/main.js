const { describe, info, prompt, page, int, size, format } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const forms = {
  'POST /v1/videos/generations': info('生成视频', prompt,
    int('timeout_ms', '超时毫秒数', { default: 600000, min: 1, max: 1200000 }), page),
  'POST /v1/images/generations': info('生成图片', prompt, size,
    int('n', '图片数量', { default: 1, min: 1, max: 4 }), format, page)
}

const accountHosts = ['dola.com']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
