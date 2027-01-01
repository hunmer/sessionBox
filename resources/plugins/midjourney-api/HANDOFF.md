# Midjourney API Bridge

在 SessionBox 中打开 https://www.midjourney.com/imagine 并登录，保持标签页打开。
插件依赖相邻的 `_shared`，启用后打开统一 HTTP 调试面板中的「Midjourney 生图」表单，或使用 SessionBox 网关前缀 `/api/midjourney-api`。
本地端口无独立鉴权，仅供可信本机客户端使用。多账号请用 `x-session-page` 指定页面 ID，否则选第一个打开的匹配页面。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /health | 服务存活 |
| GET | /v1/models | 模型 midjourney |
| GET | /v1/sessionbox/pages | 会话列表，open 仅表示标签已打开 |
| GET | /v1/images/history?limit=10 | 最近任务，limit 为 1 到 100 |
| GET | /v1/images/jobs/{id} | 查询状态及完成后的图片 URL |
| POST | /v1/images/generations | 提交一组图片并等待完成，沿用账号隐私设置 |
| POST | /v1/images/uploads | 上传本地素材并返回 url、width、height |
| GET | /v1/images/files/{id}/{index} | 登录页读取 PNG，preview=1 返回 WebP 预览，page_id 可指定会话 |
| POST | /v1/images/edits | 选图操作，提交后返回格式同生图 |

```json
{"model":"midjourney","prompt":"watercolor landscape","size":"1536x1024","n":1}
```

提交会消耗账号额度。size 转换成宽高比，提示词中已有 --ar 或 --aspect 时优先采用提示词。n 仅限制返回张数，默认返回整组。轮询约 5 分钟后超时，使用错误中的任务 ID 查询，避免重复提交。

生成和编辑都接受 `"async":true`，返回 HTTP 202 和任务 id，可通过 jobs 接口续查。页面采用异步模式，切勿在超时后直接重复提交。历史和任务接口会返回提示词、尺寸和图片地址。

## 生图参数

| 字段 | 取值 |
|---|---|
| prompt | 必填。支持直接填写网页参数，同名参数优先使用提示词中的值 |
| version / aspect_ratio | 默认 "9"，例如 "7"、"niji 7" 和 "4:3"，aspect_ratio 优先于 size |
| stylize / chaos / weird | 整数，分别为 0–1000、0–100、0–3000 |
| seed / stop | 整数，分别为 0–4294967295 和 10–100 |
| quality | 0.25、0.5、1、2、4 |
| raw / tile / hd / draft | 布尔值 |
| negative_prompt | 要排除的内容 |
| image_url / image_weight | 构图参考图 HTTPS 地址，权重 0–3 |
| style_url / style_weight | 风格参考图 HTTPS 地址，权重 0–1000 |
| edit_urls | V9 / V8.x 人物参考，最多 4 张 HTTPS 图片，按顺序拼接为 --edit，不兼容 --tile |
| omni_url / omni_weight | V7 单张主体参考图 HTTPS 地址，权重 1–1000 |
| speed | fast、turbo、relax，默认沿用账号设置 |

人物一致性默认使用 V9。带人物参考时按网页规则转为 V8.2 Edit Model，任务记录显示 --v 8.2。上传素材后将返回的 url 放入 edit_urls。可搭配 style_url。旧调用仅传 omni_url 时沿用 V7，不与 edit_urls 混用。已有任务的编辑仍沿用原版本逻辑。

```json
{"prompt":"保持人物五官和发型，在海边散步","edit_urls":["https://s.mj.run/example"],"async":true}
```

## 编辑已有图片

```json
{"action":"remix","job_id":"原任务 ID","index":0,"strength":"strong","prompt":"a red boat at night --v 7","async":true}
```

index 从 0 开始，默认 0。使用原任务所属账号。在统一面板选择图片编辑接口并填写原任务 ID 和图片序号。

| action | 说明 |
|---|---|
| remix | 改图，必填新 prompt，strength 为 subtle 或 strong |
| vary | 变化，strength 为 subtle 或 strong |
| upscale | 放大，strength 为 subtle 或 creative |
| zoom | 缩放扩图，必填 prompt，zoom 为 1.01–2，默认 2 |
| pan | 定向扩图，必填 prompt，direction 为 left、right、up、down，fraction 为 0.1–1，默认 0.5 |
| reroll | 整组重做，可选新 prompt |

## 本地图片与蒙版

在「图片参考」中拖入 PNG、JPEG 或 WebP。构图和风格参考各支持最多 4 张，主体参考支持 1 张。需要蒙版重绘时，使用编辑 API 提交已准备好的透明 PNG。

上传请求体为 `{"image":"data:image/png;base64,..."}`，编码前最多约 12 MiB。使用同一账号将返回的 url 和尺寸传入编辑接口，示例如下。

```json
{"action":"canvas","edit_url":"https://s.mj.run/示例","width":1232,"height":928,"masked":true,"prompt":"a sailboat on a lake","version":"8.2","async":true}
```

蒙版编码在 PNG 的透明通道内。masked 表示有透明区域。采用画布实际比例，覆盖提示词中的画幅，移除不兼容的种子、质量、停止、平铺及草稿参数。画布默认 V8.2，可选 V8.1、Niji 8。

## 扩图与版本

pan 和 zoom 根据提示词中的模型版本选择流程，缺省时查询原任务。V8.1、V8.2、Niji 8 和 V9 先在浏览器生成透明画布，再上传并提交 edit_diffusion。与网页一致，V9 使用 V8.2 编辑模型。旧版本保留 pan 和 outpaint 流程。

真实账号已验证 V8.1 缩放、V8.2 缩放和定向扩图、V9 原图扩图、Niji 8 向上扩图、PNG 本地上传、蒙版重绘和图层合成。网页内部接口可能变化，选项取决于账号和模型。
