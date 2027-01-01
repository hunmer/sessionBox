const { describe, info, text, int, bool, page, prompt, model } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const asyncMode = bool('async', '异步提交', false)
const forms = {
  'GET /editor.js': info('编辑器脚本'),
  'GET /v1/images/history': info('历史作品', int('limit', '返回数量', { default: 20, min: 1, max: 100, example: 5 }), page),
  'GET /v1/images/jobs/:id': info('查询绘图任务', page),
  'GET /v1/images/files/:id/:index': info('下载作品', text('page_id', '账号页面 ID'),
    text('preview', '预览图', { enum: ['0', '1'], default: '0' })),
  'POST /v1/images/uploads': info('上传参考图', text('image', '图片 Data URL', { required: true }), page),
  'POST /v1/images/generations': info('生成图片', model, prompt,
    text('aspect_ratio', '宽高比', { example: '16:9' }), text('version', '模型版本', { enum: ['6', '6.1', '7', '8', '8.1', '8.2', '9', 'niji 6', 'niji 7', 'niji 8'], example: '7' }),
    text('speed', '速度', { enum: ['fast', 'relax', 'turbo'] }),
    int('n', '图片数量', { min: 1, max: 4 }), int('stylize', '风格强度', { min: 0, max: 1000 }),
    int('seed', '随机种子', { min: 0, max: 4294967295 }), text('image_url', '参考图 URL'),
    int('chaos', '多样性', { min: 0, max: 100 }), int('weird', '怪异度', { min: 0, max: 3000 }),
    int('stop', '停止百分比', { min: 10, max: 100 }),
    { type: 'number', name: 'quality', description: '质量', enum: [0.25, 0.5, 1, 2, 4] },
    { type: 'number', name: 'image_weight', description: '构图权重', min: 0, max: 3 },
    text('style_url', '风格参考 URL'), int('style_weight', '风格权重', { min: 0, max: 1000 }),
    text('omni_url', '主体参考 URL'), int('omni_weight', '主体权重', { min: 1, max: 1000 }),
    text('negative_prompt', '排除内容'), bool('raw', '原始风格', false), bool('tile', '无缝平铺', false),
    bool('hd', '高清', false), bool('draft', '草稿', false), asyncMode, page),
  'POST /v1/images/edits': info('编辑作品', model, text('job_id', '原任务 ID', { required: true }),
    text('action', '操作', { enum: ['upscale', 'vary', 'remix', 'reroll', 'pan', 'zoom'], default: 'upscale' }),
    int('index', '图片序号', { min: 0, max: 3, default: 0 }),
    text('strength', '强度', { enum: ['subtle', 'creative', 'strong'], default: 'subtle' }),
    text('direction', '扩展方向', { enum: ['left', 'right', 'up', 'down'] }),
    text('prompt', '新提示词'), asyncMode, page)
}

for (const key of ['POST /v1/images/generations', 'POST /v1/images/edits', 'GET /v1/images/jobs/:id', 'GET /v1/images/history']) {
  forms[key].imageRoute = '/v1/images/files/:id/:index'
}

const reference = {
  path: '/v1/images/uploads', field: 'image', result: 'url',
  accept: ['image/png', 'image/jpeg', 'image/webp'], maxMB: 12
}
forms['POST /v1/images/generations'].form = {
  uploads: { image_url: reference, style_url: reference, omni_url: reference },
  showWhen: {
    image_weight: { field: 'image_url' }, style_weight: { field: 'style_url' }, omni_weight: { field: 'omni_url' }
  },
  task: {
    submit: { async: true }, path: '/v1/images/jobs/:id', countField: 'n',
    success: ['completed'], failure: ['cancelled', 'failed', 'error'], retryNotFound: 4
  },
  history: { path: '/v1/images/history', limit: 20, titleField: 'prompt' },
  title: 'Midjourney 生图', submit: '生成图片', workbenchLabel: '高级编辑器',
  groups: [
    { title: '画面描述', fields: ['prompt', 'negative_prompt', 'version', 'aspect_ratio', 'speed', 'n'] },
    { title: '画面参数', collapsed: true, fields: ['stylize', 'chaos', 'weird', 'seed', 'stop', 'quality', 'raw', 'tile', 'hd', 'draft'] },
    { title: '图片参考', collapsed: true, fields: ['image_url', 'image_weight', 'style_url', 'style_weight', 'omni_url', 'omni_weight'] }
  ]
}

const accountHosts = ['www.midjourney.com']
module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
