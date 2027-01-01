# 抖音创作者 API

在 SessionBox 设置里启用 MCP，登录抖音创作者中心，停留在首页。打开[网关 demo](http://127.0.0.1:19100/api/douyin-creator-api/) 或[直连 demo](http://127.0.0.1:19208/)，选择目标标签页和接口。首次建议用「账号信息」核对抖音号，再选择「整批采集 · 复盘 v1」。完成后可下载 JSON。

插件只在本机回环地址提供服务。HTTP 服务通过本机 MCP 操作已登录标签页、监听白名单内的页面请求、读取业务响应。需要保持标签页打开。服务不接受任意 URL 或脚本，不保存登录凭据、网络原文或正式档案。默认信任本机调用方。需要额外鉴权时，在启动 SessionBox 前配置环境变量 `DOUYIN_CREATOR_API_TOKEN`，所有 `/v1/*` 请求均需携带 `Authorization: Bearer <令牌>`。demo 支持手动输入令牌。

## HTTP 接口

默认网关前缀为 `http://127.0.0.1:19100/api/douyin-creator-api`，直连前缀为 `http://127.0.0.1:19208`。网关端口随 SessionBox 配置变化，MCP 默认使用 9527。GET 采集接口可以在查询参数里指定 `tabId` 和 `account`，POST 则放在 JSON 请求体里。作品 ID 和抖音号用字符串传递。

| 请求 | 结果或使用方式 |
| --- | --- |
| GET `/health` | 服务在线、是否忙碌、是否开启令牌校验。登录状态用账号接口核对 |
| GET `/v1/accounts` | 已打开的创作者中心标签，返回 `tabs[].tabId/title/active`。多个标签必须指定目标 |
| GET `/v1/account` | 当前账号 `id` 和 `name` |
| GET `/v1/overview?days=7` | 7 或 30 天汇总，默认 7 天。周环比只保留与首页日期和数值一致的字段 |
| GET `/v1/trends?days=30` | 每日日期、播放量、净增，默认 30 天，也支持 7 天 |
| GET `/v1/benchmark` | 同类作者对比，独立统计口径 |
| GET `/v1/fans/profile` | 账号粉丝画像与关注词 |
| GET `/v1/posts?all=true` | 自动滚动分页，省略 all 时只读第一页。返回 total、received、excluded、pages、complete、posts |
| GET `/v1/posts/{id}` | 作品基本信息和表现指标 |
| GET `/v1/posts/{id}/traffic` | 来源、搜到作品的词、看后搜词，比例为百分数 |
| GET `/v1/posts/{id}/retention` | 按时间排列的留存点，保留 0–1 原始比率 |
| GET `/v1/posts/{id}/audience` | 单作品观众分布和偏好 |
| GET `/v1/posts/{id}/keywords` | 评论热词、排名、分值，不含评论原文 |
| POST `/v1/collect` | 默认异步，HTTP 202 返回 id。设置 `async:false` 直接等待 v1 数据 |
| GET `/v1/jobs/{id}` | status 为 running、succeeded 或 failed。查看 progress、result 或 error |

## 批量调用

```sh
base="http://127.0.0.1:19100/api/douyin-creator-api"
curl -sS "$base/v1/account"
curl -sS "$base/v1/collect" -H "Content-Type: application/json" \
  -d '{"periods":[7,30],"posts":"all","details":{"latest":2,"topGained":1},"profile":true,"benchmark":true,"async":true,"format":"review-v1"}'
curl -sS "$base/v1/jobs/替换为任务ID"
```

- 除详情数量外，示例使用默认值。`periods` 必须含 7，30 可选。`posts:false` 可省略作品采集。`latest` 和 `topGained` 默认为 0，分别支持 0–20，重复作品只采一次。按北京时间计算日期。
- 下载或传给复盘工具的是成功任务的 `result`。服务最多保存 20 个内存任务，完成 15 分钟后过期，重启清空。插件不会执行入库或定时同步。
- 采集期间页面会导航和滚动。建议从首页启动。结束时恢复原网址并释放标签，不恢复临时筛选和滚动位置。用户接管后停止操作。整个插件同时只执行一个采集，冲突返回 409。
- 校验作品分页游标、后台总数与去重数、周月日期和逐日合计。总数包含明确私密且无播放指标的作品，可分析列表排除这部分。超时缺失的月报或详情见 `warnings`。单项读取失败时查看 HTTP 状态或任务 error，先检查登录和 MCP，再核对页面控件与业务路径。
- 运行 `pnpm test:plugins` 和 `pnpm check:contracts` 检查插件与跨进程约定。Node 22.14 环境下可加 `NODE_OPTIONS="--experimental-strip-types"`。
