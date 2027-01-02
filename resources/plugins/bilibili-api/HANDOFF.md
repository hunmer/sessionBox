# 哔哩哔哩 API

在 SessionBox 中打开 [B 站首页](https://www.bilibili.com/) 或 [个人空间](https://space.bilibili.com/) 并登录，保持标签页打开。在插件管理中启用「哔哩哔哩 API」，选择账号后点击「查询收藏夹」。切换到「收藏夹内容」可下拉选择该账号的收藏夹。

插件复用 SessionBox 的页面会话，无需填写 Cookie 或另启服务。默认网关端口为 19100，按实际设置调整。[本机接口文档](http://127.0.0.1:19100/docs/bilibili-api/api.md) 在插件启用后可用。

```sh
base="http://127.0.0.1:19100/api/bilibili-api"
curl -sS "$base/v1/sessionbox/pages"
page="替换为已打开的页面 id"
curl -sS -H "x-session-page: $page" "$base/v1/sessionbox/account"
curl -sS -H "x-session-page: $page" "$base/v1/folders"
folder="替换为上一步的 media_id"
curl -sS -H "x-session-page: $page" "$base/v1/favorites?media_id=$folder&pn=1&ps=10"
```

| GET 路径 | 用途 |
| --- | --- |
| `/health` | 检查插件是否可用，不检查登录 |
| `/v1/sessionbox/pages` | 列出可选择的 B 站页面和打开状态 |
| `/v1/sessionbox/account` | 查询当前账号的 mid、昵称、头像和等级 |
| `/v1/folders` | 查询用户收藏夹，返回 folders 数组 |
| `/v1/favorites?media_id=收藏夹ID` | 查询收藏，返回视频 bvid、资源标识 resource 和收藏时间等 |
| `/v1/following` | 查询关注的 UP 主及其 mid |
| `/v1/posts?mid=用户UID` | 查询投稿，order 支持 pubdate（默认）、click、stow |
| `/v1/detail?bvid=视频BV号&page=1` | 视频详情、分 P 列表及指定分 P 的播放地址 links |

- 收藏夹、关注和投稿的 `mid` 默认是 `self`，查询其他用户时传数字 UID，结果受可见性限制。
- 收藏、关注和投稿按 `pn`（从 1 开始）和 `ps` 分页，每页默认及上限依次为 36、24、30。返回 `items`、`total`、`has_more`，翻页时保持 ps 不变。时间为 Unix 秒。
- 播放地址有时效，画质取决于账号权限。`kind=video` 为音视频合一的地址，同一 order 可能有备用地址。`kind=dash` 的视频和音频分别在 url 与 audio_url 中。

## 写入账号

所有 POST 都需要 `x-session-page` 请求头和 JSON 请求体。先核对账号和目标，以下仅为格式示例。

| POST 路径 | JSON 请求体 |
| --- | --- |
| `/v1/folders/add` | `{"title":"临时收藏夹","privacy":1}` |
| `/v1/folders/edit` | `{"media_id":"56","title":"新标题","privacy":1,"intro":"简介"}` |
| `/v1/folders/delete` | `{"media_id":"56","title":"当前完整标题"}` |
| `/v1/favorites/cancel` | `{"media_id":"56","resources":["7:2","8:2"]}` |

- privacy 必填，1 为私密，0 为公开。编辑时保留封面，省略 intro 保留原简介。
- 删除夹会移除其中的收藏，需输入当前完整标题，默认收藏夹不可删除。批量取消每次传 1 至 20 个收藏条目的 resource，格式为资源 ID 和类型用冒号连接。
- 只有一个匹配的打开页面时，读请求可省略账号头。出现超时或站点验证提示时，先在页面核对结果，插件不会自动重发写请求。

## 创作中心数据分析

从 [B 站数据中心](https://member.bilibili.com/platform/data-up/video/) 或主站选取已登录的创作者账号。以下均为只读 GET，完整路径是 `/v1/analytics/` 加上表内路径。只能查询所选页面的账号数据。多个匹配页面打开时，需要指定 `x-session-page`。返回的统计、观众画像、收益和非公开稿件信息请妥善保管。

```sh
curl -sS -H "x-session-page: $page" "$base/v1/analytics/overview?days=7"
curl -sS -H "x-session-page: $page" "$base/v1/analytics/trend?days=30&metric=play"
curl -sS -H "x-session-page: $page" "$base/v1/analytics/archives?pn=1&ps=10"
bv="替换为上一步 items 中的 bvid"
curl -sS -H "x-session-page: $page" "$base/v1/analytics/archive?section=play&bvid=$bv"
```

| 路径 | 功能及参数，枚举首项为默认值 |
| --- | --- |
| `overview` | 核心数据。days 可选 7、30、90、1（昨日）、all（累计）。current 为本期，previous 为站点返回的上期值，log_date 为更新日期 |
| `trend` | 时间范围同概览。metric 可选 play、visitor、fan、like、fav、coin、dm、comment、share。data.tendency 为趋势点 |
| `report` | period 可选 week（周报）、month（月报）、30d（近 30 天）。section 可选 overview 总览、play 播放、fans 涨粉、archives 投稿、top 高播 |
| `archives` | 我的稿件，pn 默认 1，ps 默认及上限 20。items 中的 bvid 用于单稿分析，videos 中的 cid 用于分 P 留存 |
| `compare` | 近期稿件对比，size 为 1 至 10，默认 10。items 中的 stat 包含互动、跳出、转粉等指标 |
| `archive` | 传 bvid。section 可选 overview 核心数据、播放来源与观众画像，play 播放分析，conversion 转粉分析，realtime 实时播放量 |
| `archive/trend` | 传 bvid，metric 可选 play 播放、fan 涨粉。返回站点提供的按天和按小时趋势 |
| `retention` | 传分 P 的 cid。data 包含退出曲线、平均播放进度、完播率和弹幕分布 |
| `fans` | 粉丝变化，days 可选 7、30、90、1 |
| `fans/trend` | 时间范围同粉丝变化。metric 可选 total 总数、follow 新增、unfollow 取关、active 活跃 |
| `fans/profile` | 性别、年龄、地域、兴趣及活跃时段。group 可选 total 全部、follow 新增、unfollow 取关 |
| `fans/analysis` | section 可选 sources 来源、activity 活跃、growth 近期投稿涨粉 |
| `articles` | 专栏。section 可选 overview 概览、trend 近 30 天趋势、rank 来源稿件。后两者支持 metric 为 view、reply、like、coin、fav、share，无数据时返回空数组 |
| `income` | 收益汇总 summary 和每日趋势 trend。days 仅支持 30、7，metric 可选 total 总收益、custom 自定义充电。保留站点原始数值 |

除单独说明的汇总和列表外，分析明细均在 `data` 下，保留创作中心原始字段和日期格式。核心数据中的 fan 表示区间净增粉丝，累计时表示粉丝总数。历史累计不提供空间访客总数。实时播放量和按日汇总的更新时间可能不同。
