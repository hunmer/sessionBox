import forms from '../../_shared/http-forms.cjs'
import { analytics } from './analytics.mjs'

const { describe, info, page, text, int } = forms
export const accountHosts = ['www.bilibili.com', 'space.bilibili.com', 'member.bilibili.com']
const mid = text('mid', '用户 UID，self 表示当前账号', { default: 'self' })
const pn = int('pn', '页码', { min: 1, default: 1 })
const ps = max => int('ps', '每页数量', { min: 1, max, default: max })
const folder = text('media_id', '收藏夹 ID', { required: true })
const target = { ...page, required: true }
const title = text('title', '收藏夹标题', { required: true })
const privacy = text('privacy', '可见范围，1 私密，0 公开', { required: true, enum: ['1', '0'] })

const routes = {
  'GET /v1/folders': {
    ...info('收藏夹列表', page, mid),
    form: { title: '收藏夹列表', submit: '查询收藏夹', groups: [{ title: '用户', fields: ['mid'] }] }
  },
  'GET /v1/favorites': info('收藏夹内容', page, {
    ...folder, options: { source: 'route', path: '/v1/folders', items: 'folders', value: 'media_id', label: 'title' }
  }, pn, ps(36)),
  'GET /v1/following': info('关注列表', page, mid, pn, ps(24)),
  'GET /v1/posts': info('UP 主投稿', page, mid, pn, ps(30),
    text('order', '按发布、播放或收藏排序', { enum: ['pubdate', 'click', 'stow'], default: 'pubdate' })),
  'GET /v1/detail': info('视频详情与播放地址', page,
    text('bvid', '视频 BV 号', { required: true, example: 'BV1xx411c7mD' }),
    int('page', '分 P 页码', { min: 1, default: 1 })),
  'POST /v1/favorites/cancel': info('批量取消收藏', target, folder, {
    name: 'resources', type: 'array', items: { type: 'string' }, required: true,
    description: '收藏列表中的 resource（ID:类型），每次 1 至 20 条'
  }),
  'POST /v1/folders/add': info('新建收藏夹', target, title, privacy),
  'POST /v1/folders/edit': info('编辑收藏夹', target, folder, title, privacy, text('intro', '简介，省略则保留')),
  'POST /v1/folders/delete': info('删除收藏夹及其中的收藏', target, folder,
    text('title', '输入该收藏夹当前的完整标题以确认删除', { required: true }))
}

for (const [path, route] of Object.entries(analytics)) {
  routes['GET /v1/analytics/' + path] = info(route.description, page, ...route.fields)
}

export function describeRoutes(handlers) {
  return describe(handlers, routes, accountHosts)
}
