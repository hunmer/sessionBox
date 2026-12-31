# Midjourney API Bridge

在 SessionBox 中打开 https://www.midjourney.com/imagine 并登录，保持标签页打开。
插件依赖相邻的 `_shared`，启用后访问 http://127.0.0.1:19207/ 或使用 SessionBox 网关前缀 `/api/midjourney-api`。
本地端口无独立鉴权，仅供可信本机客户端使用。多账号请用 `x-session-page` 指定页面 ID，否则选第一个打开的匹配页面。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /health | 服务存活 |
| GET | /v1/models | 模型 midjourney |
| GET | /v1/sessionbox/pages | 会话列表，open 仅表示标签已打开 |
| GET | /v1/images/history?limit=10 | 最近任务，limit 为 1 到 100 |
| GET | /v1/images/jobs/{id} | 查询状态及完成后的图片 URL |
| POST | /v1/images/generations | 提交一组图片并等待完成，沿用账号隐私设置 |
| POST | /v1/images/edits | 选图操作，提交后返回格式同生图 |

```json
{"model":"midjourney","prompt":"watercolor landscape","size":"1536x1024","n":1}
```

提交会消耗账号额度。size 转换成宽高比，提示词中已有 --ar 或 --aspect 时优先采用提示词。n 仅限制返回张数，默认返回整组。轮询约 5 分钟后超时，使用错误中的任务 ID 查询，避免重复提交。

两种 POST 都接受 `"async":true`，返回 HTTP 202 和任务 id，可通过 jobs 接口续查。页面采用异步模式，切勿在超时后直接重复提交。历史和任务接口会返回提示词、尺寸和图片地址。

## 生图参数

| 字段 | 取值 |
|---|---|
| prompt | 必填。支持直接填写网页参数，同名参数优先使用提示词中的值 |
| version / aspect_ratio | 例如 "7"、"niji 7" 和 "4:3"，aspect_ratio 优先于 size |
| stylize / chaos / weird | 整数，分别为 0–1000、0–100、0–3000 |
| seed / stop | 整数，分别为 0–4294967295 和 10–100 |
| quality | 0.25、0.5、1、2、4 |
| raw / tile / hd / draft | 布尔值 |
| negative_prompt | 要排除的内容 |
| image_url / image_weight | 构图参考图 HTTPS 地址，权重 0–3 |
| style_url / style_weight | 风格参考图 HTTPS 地址，权重 0–1000 |
| omni_url / omni_weight | 主体参考图 HTTPS 地址，权重 1–1000 |
| speed | fast、turbo、relax，默认沿用账号设置 |

## 编辑已有图片

```json
{"action":"remix","job_id":"原任务 ID","index":0,"strength":"strong","prompt":"a red boat at night --v 7","async":true}
```

index 从 0 开始，默认 0。使用原任务所属账号。页面可点击图片选中，也可复用提示词或将图片设为参考。

| action | 说明 |
|---|---|
| remix | 改图，必填新 prompt，strength 为 subtle 或 strong |
| vary | 变化，strength 为 subtle 或 strong |
| upscale | 放大，strength 为 subtle 或 creative |
| zoom | 缩放扩图，必填 prompt，zoom 为 1.01–2，默认 2 |
| pan | 定向扩图，必填 prompt，direction 为 left、right、up、down，fraction 为 0.1–1，默认 0.5 |
| reroll | 整组重做，可选新 prompt |

使用网页内部接口，协议可能变化。V7 实测过文生图、参考图、双参考、改图、变化、两种放大、两种扩图和重做。其他版本可用操作、参数组合和速度受模型及账号权限限制，尤其新版模型扩图使用不同的编辑流程。未接入本地文件上传、画笔蒙版或图层编辑。
