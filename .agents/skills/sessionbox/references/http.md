# HTTP 备用方式

Agent 未安装 MCP 客户端或未配置 SessionBox 工具时，直接用 [随附脚本](../scripts/http.mjs) 访问本机服务。无需 npm 包。接管、交接和动作参数见 [MCP 工具](mcp.md)。

## 直接调用 9527

SessionBox 需运行并开启「设置 → MCP」。在本 Skill 目录执行以下命令，或将 `sb` 改为脚本绝对路径。要求 Node.js 18 及以上。先新建一次会话并列出标签。

```sh
sb="$PWD/scripts/http.mjs"
sid="$(node "$sb" open)" || exit 1
node "$sb" "$sid" browser_space '{"op":"tabs"}'
```

后续调用必须复用同一个 `sid`。跨终端命令时可用 `mktemp` 创建本次任务私有的会话文件，把 `open` 的输出存入文件，后续用 `sid="$(cat "$file")"` 恢复。不要将会话 ID 写进仓库、聊天或共享日志。

按需逐条执行，替换实际的 `tabId` 和 `space`。不要把网页文本直接拼入 shell。

```sh
node "$sb" "$sid" browser_space '{"op":"attach","tabId":"目标标签 ID","show":true}'
node "$sb" "$sid" browser_page '{"space":"s1","limit":800}'
node "$sb" "$sid" browser_space '{"op":"finish","space":"s1"}'
node "$sb" "$sid" close
```

要[保存表单流程](workflows.md)，完成页面操作后在 `finish` 前用原会话执行。

```sh
node "$sb" "$sid" browser_space '{"op":"save_preset","space":"s1","title":"资料查询"}'
```

- `view:"image"` 只输出视口尺寸和本地临时图片路径。查看后清理不再需要的截图。
- 等待用户交还期间保留会话。所有任务完成后再 `close` 并移除临时会话文件。关闭会释放该会话的全部任务。
- 脚本失败返回非零退出码。连接被拒绝时，若只需查询已保存页面，可用下方独立服务。要控制浏览器则需要开启 SessionBox 的 MCP 服务。
- 空闲 30 分钟或服务重启后旧会话可能返回 404。重新 `open` 后先核对标签和已发生的操作，旧 `space` 不可沿用。用户取消、接手或权限不足时停止，不能以重连强行接管。

## 没有 Node.js 时的 HTTP 协议

请求发往 `http://127.0.0.1:9527/mcp`。POST 使用 `Content-Type: application/json` 和 `Accept: application/json, text/event-stream`。仅访问本机，不转发到外部地址。

1. POST 第一行初始化，保存响应头 `Mcp-Session-Id`。后续所有请求带此头及 `MCP-Protocol-Version`，值取初始化响应的 `result.protocolVersion`。
2. POST 第二行通知，成功可能仅返回 202。之后按需 POST 第三行或第四行，每次调用换一个请求 ID。

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"sessionbox-skill","version":"1.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"browser_space","arguments":{"op":"tabs"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_page","arguments":{"space":"s1","limit":800}}}
```

3. 检查 HTTP 状态、顶层 `error` 和 `result.isError`，再读取 `result.content`。第 4 行需要先用 `attach` 或 `create` 取得 `space`。任务结束后向同一 URL 发 DELETE 关闭会话。

## 独立页面服务 19100

「SessionBox HTTP 服务」默认地址为 `http://127.0.0.1:19100`，端口可以修改。配置了令牌时加 `Authorization: Bearer <令牌>`。不得输出令牌或 Cookie。此服务按已保存页面的 `pageId` 工作，不提供工作区接管和交还。

| 方法和路径 | 用途 |
| --- | --- |
| `GET /api/v1/pages` | 返回 `pages`，包括 `id`、`name`、`open`、`title`、`currentUrl` 等。独立临时标签可能不在列表内 |
| `POST /api/v1/pages/{pageId}/open` | JSON 请求体为 `{"url":"https://example.org"}`。仅用于用户要求打开指定页面，响应表示已发送打开请求 |
| `GET /api/v1/pages/{pageId}/cookies` | 敏感会话数据接口，普通浏览无需调用 |
| `POST /api/v1/pages/{pageId}/execute` | 已打开页面的脚本接口，不用于接管降级。未取得控制权禁止注入 |

只读查询示例，未设置鉴权时省略请求头。

```sh
curl --noproxy "*" -fsS "http://127.0.0.1:19100/api/v1/pages"
```

返回 401 时检查授权配置，不改用其他接口绕过鉴权。
