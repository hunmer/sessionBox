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

## 本地图片与蒙版

1. 点击「本地图片」选择 PNG、JPEG 或 WebP。也可选择历史图片，点「加入画布」。首张图确定画幅，长边最多 4096 像素。
2. 再次添加会叠加新图层。选择「移动图层」拖动，用滑块调整缩放、角度、不透明度，支持调整顺序、隐藏和删除。
3. 画笔作用于合成画布。擦除处显示棋盘格，模型将补绘透明区域。可恢复、撤销笔画或清除蒙版。生成模型可能改变未擦除的区域。
4. 输入提示词并提交画布重绘。也可导出透明 PNG，或上传为构图、风格、主体参考图。上传为参考后用「返回画布」恢复编辑。
5. 仅上传合成图，图层和笔画在当前窗口内存中，刷新、关闭窗口或切换账号会清空。

上传请求体为 `{"image":"data:image/png;base64,..."}`，编码前最多约 12 MiB。使用同一账号将返回的 url 和尺寸传入编辑接口，示例如下。

```json
{"action":"canvas","edit_url":"https://s.mj.run/示例","width":1232,"height":928,"masked":true,"prompt":"a sailboat on a lake","version":"8.2","async":true}
```

蒙版编码在 PNG 的透明通道内。masked 表示有透明区域。采用画布实际比例，覆盖提示词中的画幅，移除不兼容的种子、质量、停止、平铺及草稿参数。画布默认 V8.2，可选 V8.1、Niji 8。

## 扩图与版本

pan 和 zoom 根据提示词中的模型版本选择流程，缺省时查询原任务。V8.1、V8.2、Niji 8 和 V9 先在浏览器生成透明画布，再上传并提交 edit_diffusion。与网页一致，V9 使用 V8.2 编辑模型。旧版本保留 pan 和 outpaint 流程。

真实账号已验证 V8.1 缩放、V8.2 缩放和定向扩图、V9 原图扩图、Niji 8 向上扩图、PNG 本地上传、蒙版重绘和图层合成。网页内部接口可能变化，选项取决于账号和模型。
