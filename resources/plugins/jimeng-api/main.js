const { describe, info, text, int, prompt, page, format, size } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const forms = {
  'GET /v1/models': info('模型列表', text('live', '实时查询', { enum: ['0', '1'] }), page),
  'POST /v1/images/generations': info('生成图片', prompt, text('model', '模型', { default: 'jimeng-4.5' }),
    size, int('n', '图片数量', { min: 1 }), text('resolution', '分辨率', { default: '2k' }),
    { name: 'sample_strength', description: '采样强度', type: 'number', default: 0.5 },
    text('negative_prompt', '排除内容'), format, page),
  'POST /v1/videos/generations': info('生成视频', prompt, text('model', '模型', { default: 'seedance-2.5' }),
    int('duration', '秒数', { min: 1, default: 5 }), text('ratio', '宽高比', { default: '16:9' }),
    text('resolution', '分辨率', { default: '720p' }), { name: 'images', type: 'array', description: '参考图 URL' }, format, page)
}

const accountHosts = ['jimeng.jianying.com', 'dreamina.capcut.com']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
