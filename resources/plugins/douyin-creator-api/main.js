const { describe, info, text, int, bool } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const account = [
  text('tabId', '创作者账号页面', {
    options: { source: 'route', path: '/v1/accounts', items: 'tabs', value: 'tabId', label: 'title' }
  }),
  text('account', '账号校验（可选）')
]
const token = text('Authorization', 'Bearer 令牌（如已配置）', { in: 'header' })
const forms = {
  'GET /v1/accounts': info('账号列表', token),
  'GET /demo.html': info('调试页面'),
  'GET /demo.js': info('调试脚本'),
  'GET /v1/jobs/:id': info('查询采集任务', token),
  'GET /v1/overview': info('账号概览', int('days', '天数', { enum: [7, 30], default: 7, example: 30 }), ...account, token),
  'GET /v1/trends': info('趋势分析', int('days', '天数', { enum: [7, 30], default: 30 }), ...account, token),
  'GET /v1/posts': info('作品列表', bool('all', '全部作品', false), ...account, token),
  'POST /v1/collect': info('采集创作数据', ...account,
    { name: 'periods', description: '统计周期（天）', type: 'array', items: { type: 'integer', enum: [7, 30] }, default: [7, 30], example: [7] },
    { name: 'posts', description: '采集作品', type: 'string', enum: ['all', false], default: 'all' },
    { name: 'details', type: 'object', description: '作品详情', fields: [
      int('latest', '最新作品数', { default: 0, min: 0, max: 20 }),
      int('topGained', '涨粉作品数', { default: 0, min: 0, max: 20 })
    ] }, bool('profile', '粉丝画像', true), bool('benchmark', '同行对比', true), bool('async', '异步执行', true), token)
}
for (const [path, label] of Object.entries({
  account: '账号信息', benchmark: '同行对比', 'fans/profile': '粉丝画像',
  'posts/:id': '作品详情', 'posts/:id/traffic': '流量来源', 'posts/:id/retention': '留存数据',
  'posts/:id/audience': '受众分析', 'posts/:id/keywords': '搜索关键词'
})) forms['GET /v1/' + path] = info(label, ...account, token)

module.exports = {
  accountHosts: ['creator.douyin.com'],
  accountTab: true,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms))
  }
}
