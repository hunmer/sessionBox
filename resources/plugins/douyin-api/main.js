const { describe, info, page, text, int } = require('../_shared/http-forms.cjs')
const { createRoutes } = require('./service/server.mjs')

const accountHosts = ['www.douyin.com']
const cursor = text('cursor', '上一页返回的游标，首页填 0', { default: '0' })
const count = int('count', '每页数量', { min: 1, max: 20, default: 20 })
const user = text('sec_user_id', '用户 sec_uid，self 表示当前账号', { default: 'self' })
const sampleId = '7665364150679587323'
const id = text('aweme_id', '作品 ID（数字字符串）', { required: true, default: sampleId })
const ids = {
  name: 'aweme_ids', type: 'array', items: { type: 'string' }, required: true,
  description: '作品 ID 列表（1 至 20 个数字字符串）', default: [sampleId]
}
const target = { ...page, required: true }
const forms = {
  'GET /v1/favorites': {
    ...info('我的收藏', page, cursor, count),
    form: { title: '我的收藏', submit: '查询收藏', groups: [{ title: '分页', fields: ['cursor', 'count'] }] }
  },
  'GET /v1/likes': info('喜欢列表', page, user, cursor, count),
  'GET /v1/history': info('观看历史', page, cursor, count),
  'GET /v1/watchlater': info('稍后再看', page, cursor),
  'GET /v1/following': info('关注列表', page, user, cursor, count),
  'GET /v1/posts': info('用户发布的作品', page, user, cursor, { ...count, default: 18 }),
  'GET /v1/detail': info('作品详情和媒体链接', page, id),
  'POST /v1/likes': info('点赞作品', target, id),
  'POST /v1/likes/cancel': info('取消点赞', target, ids),
  'POST /v1/favorites/cancel': info('取消收藏', target, ids)
}

module.exports = {
  accountHosts,
  activate(context) {
    context.http.mount(config => describe(createRoutes(config), forms, accountHosts))
  }
}
