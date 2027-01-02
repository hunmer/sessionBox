# 抖音 API

在 SessionBox 中打开 [抖音个人主页](https://www.douyin.com/user/self) 并登录。保持标签页打开，在插件管理中启用「抖音 API」，选择账号后点击「查询收藏」。本插件使用抖音网页版，创作者中心的数据分析由「抖音创作者 API」提供。

默认网关前缀为 `http://127.0.0.1:19100/api/douyin-api`。端口随 SessionBox 配置变化。可在调试面板的「接入 AI」中查看 [在线文档](http://127.0.0.1:19100/docs/douyin-api/api.md)。无需单独启动服务或填写 Cookie。

```sh
base="http://127.0.0.1:19100/api/douyin-api"
curl -sS "$base/v1/sessionbox/pages"
page="替换为已打开页面的 id"
curl -sS -H "x-session-page: $page" "$base/v1/sessionbox/account"
curl -sS -H "x-session-page: $page" "$base/v1/favorites?count=5&cursor=0"
```

| 请求 | 用途 |
| --- | --- |
| GET `/health` | 插件是否可用，不检查登录 |
| GET `/v1/sessionbox/pages` | 列出抖音页面和打开状态 |
| GET `/v1/sessionbox/account` | 核对当前登录用户的昵称、uid、sec_uid |
| GET `/v1/favorites` | 收藏 |
| GET `/v1/likes` | 喜欢 |
| GET `/v1/history` | 观看历史 |
| GET `/v1/watchlater` | 稍后再看，由站点决定每页数量 |
| GET `/v1/following` | 关注用户，含 sec_uid |
| GET `/v1/posts` | 用户发布的作品 |
| GET `/v1/detail?aweme_id=作品ID` | 作品信息、文案和媒体地址。data 中包含去重的视频链接或按顺序排列的图片链接，可能过期 |
| POST `/v1/likes` | 点赞，JSON 请求体为 `{"aweme_id":"作品ID"}` |
| POST `/v1/likes/cancel` | 取消点赞，JSON 请求体为 `{"aweme_ids":["作品ID"]}` |
| POST `/v1/favorites/cancel` | 取消收藏，JSON 请求体同上 |

- 列表每次读取一页，返回 `items`、`cursor`、`has_more`、`total`。站点未提供总数时 total 为 0。首页 cursor 为 0，下一页原样传回字符串游标，可能包含冒号。has_more 为 false 或游标不再前进时停止。作品 ID 也按字符串传递。
- count 为每页条数上限，取值 1 至 20，用户作品默认 18，其余默认 20。若抖音返回更多条目，插件分段返回，翻页时会重新读取该批数据。稍后再看由站点分页，返回的 `invalid_count` 为本页失效作品数，total 包含失效作品。
- 喜欢、关注和作品可传 `sec_user_id`，默认值 `self` 表示当前账号。查看他人作品时可用关注列表中的 `sec_uid`，可见范围由抖音决定。
- 调试表单默认使用公开视频 `7665364150679587323`。发送写请求前请核对目标。详情中的 `user_digged` 为 1 表示已点赞，0 表示未点赞。单条点赞和取消点赞后插件会再查详情，未确认时返回错误，不会自动重发写请求。
- 仅有一个已打开的抖音页面时，读请求可省略 `x-session-page`。写请求必须指定该请求头，使用 `Content-Type: application/json`。操作会修改真实账号，先核对账号和作品。取消操作每次接收 1 至 20 个明确的 ID。若请求超时或部分失败，请刷新列表核对，插件不会自动重试。
- 网关信任本机调用方。未使用时可停用插件。登录失效或提示验证时，在所选抖音页面处理后再查询。
