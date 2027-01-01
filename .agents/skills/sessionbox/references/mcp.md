# SessionBox MCP 工具

默认端点为 `http://127.0.0.1:9527/mcp`。下列参数同样适用于 [HTTP 直连](http.md) 的 `tools/call`。始终在同一会话中使用返回的 `space`，它和工作区 ID、标签 ID、已保存页面 ID 各不相同。

## browser_space

| op | 参数与用途 |
| --- | --- |
| `tabs` | 列出已加载的 HTTP(S) 标签。根据 `title`、`origin`、`active` 选取 `tabId`。遇到多个同名账号且无法区分时先确认目标 |
| `attach` | 传 `tabId` 接管已有页面，返回 `{"space":"s1"}`。不会创建副本 |
| `create` | 传 `title` 和 HTTP(S) `url` 创建受控工作区，返回 `space`。默认共享浏览会话，按需用 `containerId` 隔离登录态 |
| `containers` | 列出可用的内置容器，不支持外部 Chrome 容器 |
| `list` | 返回本连接的任务和 `control`。只在 `agent` 状态操作页面 |
| `show` | 传 `space` 切到任务前台 |
| `handoff` | 传 `space` 将页面交给用户。保留连接，用户在页面点击「交还 Agent」后用 `list` 确认 |
| `finish` | 传 `space` 结束任务并保留页面。取消控制或断连后，原任务不可恢复 |
| `delete` | 传本连接 `create` 返回的 `space` 清理临时工作区。同连接 `finish` 后仍可清理。禁止清理接管的已有页面或用户接手中的任务 |
| `save_preset` | 传 `space` 和 `title`，将本次任务的成功操作[保存为表单流程](workflows.md)。不会重放 |

`attach` 和 `create` 都可传 `show:true` 切前台，默认后台。拟人鼠标默认开启，`cursorSpeed` 为 0.5–2，默认 1。`idleMotion:false` 单独关闭等待微动，`humanize:false` 关闭轨迹和微动，前台指针仍常驻。

## browser_page

传 `space` 读取可视区。可选 `url` 先导航，`actions` 再顺序执行，最后只返回一次快照。默认 `view:"text"`，正文上限 2400 字符，`limit` 可选 80–12000。只执行用 `view:"none"`，画布或 iframe 无引用时用 `view:"image"` 获取 JPEG 和 CSS 视口尺寸。图像可能已缩小，坐标需换算到 CSS 像素。无画面时先 `show`。

| 动作 op | 参数 |
| --- | --- |
| `move`、`click` | 用最近文本快照的 `ref` 或同时传 `x`、`y`，二选一 |
| `fill` | 指定目标和 `text`，替换可编辑区域的内容。日期用 `YYYY-MM-DD`，本地日期时间用 `YYYY-MM-DDTHH:mm` |
| `file` | 传文件输入框的 `ref` 和 `text` 指定的本机文件绝对路径。仅上传用户授权的文件 |
| `select` | 用原生下拉框的 `ref`，`text` 取快照中选项的 value |
| `check` | 用原生复选框的 `ref`，`text` 传字符串 `"true"` 或 `"false"` |
| `press` | 传 `key`，如 `Enter`、`Tab`、`Escape` 或 `ArrowDown`，可指定目标 |
| `scroll` | 传非零 `dy`，正数向下，可指定滚动区域内的目标 |
| `wait` | 传 `ms`，范围 1–3000 |

每步可加简短的 `label`。同工作区一次执行一批，每批最多 16 步、25 秒，遇错即停，已执行步骤不会撤销。一个工作区只能有一个任务，不同工作区可以并行，最多 12 个活动任务。新快照会使旧引用失效。页面变化、用户交还或报 `Stale ref` 时先重读，避免重复点击。

## 示例

复用用户页面。逐行调用，替换上一步实际返回的 ID 和引用。第 3 步读完再确定第 4 步的目标。

```text
browser_space {"op":"tabs"}
browser_space {"op":"attach","tabId":"目标标签 ID","show":true}
browser_page  {"space":"s1","limit":800}
browser_page  {"space":"s1","actions":[{"op":"fill","ref":"@1.0","text":"杭州"},{"op":"press","key":"Enter"}],"limit":800}
browser_space {"op":"finish","space":"s1"}
```

独立浏览时，用 `browser_space {"op":"create","title":"资料核对","url":"https://example.org"}` 替代前两步。先核对操作结果，按用户意图保留或清理。

## 调试工具

沿用同一连接的 `space`，仅在需要时开启。三个工具都支持 `offset` 从 0 分页和 `limit`（默认 20，上限 100）。

- `browser_network` 在操作前 `start`。用 `list` 查看请求，可传 `filter`。按 `requestId` 调 `detail` 查看发起栈，完成后用 `body` 读取响应。用 `console`、`websocket` 查日志和帧。`stop` 停止记录，`clear` 清空。响应、日志、帧和变量可能含隐私，按需读取。
- `browser_source` 用 `list` 列脚本，`search` 传字面量 `query`，可加 URL 片段 `filter` 或 `scriptId`。按返回的 `nextOffset` 继续，有 `moreInScript` 时用其中的 `scriptId` 和 `offset` 补查。用 `read` 传 `scriptId`、起始 `line`、`column` 和行数 `limit`。行列从 1 开始。
- `browser_debugger` 用 `set` 传当前 `scriptId`、`line`、可选 `column` 和 `condition`，或 `xhr` 传 `url` 片段。用 `remove` 传 `breakpointId`。刷新后重新定位脚本和行断点。
- 页面操作提示 `JavaScript paused` 时，已派发的动作可能生效。用 `status` 查栈，`variables` 按从 0 开始的 `frame` 和 `scope` 取值。`pause`、`stepInto`、`stepOver`、`stepOut` 后用 `status` 确认暂停位置。`resume` 恢复后重新读取页面。用 `close` 结束整个调试和采集。交接或结束任务也会清理。

分析压缩 JS 时，`browser_network start` 可传 `asyncStacks:true`。`browser_debugger listeners` 传 CSS `selector` 查询事件位置。`browser_source read` 可直接传 `requestId` 和从 0 开始的 `frame` 定位请求来源。要读格式化脚本，给 `read`、指定 `scriptId` 的 `search` 和对应的断点 `set` 一致传入 `formatted:true`。

## 脚本录制

使用 `browser_script`，用 `params` 传 JSON 参数，不要把凭据、用户输入拼进脚本。按需用 `snapshot` 和 `diff` 对比操作前后 DOM。示例按实际页面和 ID 替换。

```text
browser_script {"space":"s1","op":"execute","code":"return document.querySelectorAll(params.css).length","params":{"css":"a"},"verify":"result > 0"}
browser_script {"space":"s1","op":"save","title":"统计页面元素"}
browser_script {"space":"s1","op":"list"}
browser_script {"space":"s1","op":"get","id":"录制 ID"}
browser_script {"space":"s1","op":"run","id":"录制 ID","params":{"css":"button"}}
```

代码为异步函数体，显式返回 JSON 结果。`verify` 表达式可用 `result`、`params` 和 DOM。检查 `success` 及 `verified`，后者为 `null` 表示未校验。失败或超时后先核对页面，禁止盲目重试。`save` 在同一任务中保存最近一次成功的 `execute`，不重放。仅保存代码、校验表达式、参数名等录制信息。复用时先按同源站点 `list`、`get` 核对，再按原键名传参 `run`。回放只接受已启用的同源脚本。

## 已连接旧版 SSE 时

`/sse` 兼容入口还提供工作区、分组、页面、标签、容器、书签和代理查询，以及标签导航、窗口管理和截图。按需查看具体工具的输入定义。仅在已接管的同一连接内使用 `execute_js`、`cdp_command`。可用标准动作时优先 `browser_page`，直接调用 DOM 的 `click()` 不显示鼠标轨迹。
