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
| POST | /v1/images/generations | 提交一组图片并等待完成，使用账号的速度和隐私设置 |

```json
{"model":"midjourney","prompt":"watercolor landscape","size":"1536x1024","n":1}
```

提交会消耗账号额度。size 转换成宽高比，提示词中已有 --ar 或 --aspect 时优先采用提示词。n 仅限制返回张数，默认返回整组。轮询约 5 分钟后超时，使用错误中的任务 ID 查询，避免重复提交。

网页内部接口可能变化。通过 js-reverse-mcp 验证过 GET /api/imagine、GET /api/user-gen_settings、POST /api/job-status 和 CDN 原图。POST /api/submit-jobs 依据网页脚本实现，仅做模拟测试。
