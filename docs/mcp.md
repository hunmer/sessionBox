# 用 MCP 操作 SessionBox 工作区

## 通过 GitHub 安装 Codex 插件

先在 SessionBox 的「设置 → MCP」开启服务。使用支持 `codex plugin` 的 CLI 执行以下命令。

```sh
codex plugin marketplace add "https://github.com/hunmer/sessionBox.git"
codex plugin add "sessionbox@sessionbox-local"
```

插件包含 SessionBox 技能和默认 MCP 地址 `http://127.0.0.1:9527/mcp`，无需再执行下方的手动配置。新建 Codex 会话，输入「用 SessionBox 列出已打开的标签页」即可验证。HTTP 备用脚本需要 Node.js 18 或以上版本。

## 手动配置 MCP

在「设置 → MCP」开启服务。使用 Codex CLI 时运行下方命令，然后新开会话。也可以在 [Codex 的 MCP 配置](https://developers.openai.com/codex/mcp/)或其他支持 Streamable HTTP 的客户端里填写同一地址。

```sh
codex mcp add sessionbox --url "http://127.0.0.1:9527/mcp"
```

只在信任本机程序时开启。服务监听本机回环地址，无额外口令。旧版客户端可用 `http://127.0.0.1:9527/sse`，此入口同时开启，保留原有的标签、书签、JS 和 CDP 等管理工具。

## 试用与接管

可向 Agent 发送以下请求。

> 用 SessionBox 开两个工作区，分别打开 https://example.com 和 https://example.org 。保留当前窗口，在第一个工作区显示鼠标移向链接的过程，然后交给我操作。第二个工作区只读取标题。

工作区菜单列出全部工作区。Agent 操作时显示 `Running`，用户接管后显示「已接管」。Agent 创建的工作区右侧始终显示垃圾桶，点击可停止任务并删除工作区及其独立标签。若有额外标签、固定标签、关联页面或分组，请按提示先处理这些内容。

点击侧栏工作区切换器旁的四宫格打开「工作区概览」。只有包含标签页的工作区才显示缩略图并计入数量。点击卡片切换到任务页面或最近查看的标签，按 Esc 退出。「新建工作区」创建的工作区归用户所有。

Agent 工作区缩略图右上角的垃圾桶可以单独删除该工作区，也会停止它正在执行的任务。顶部「清理已结束的 Agent 工作区」会一并处理已结束的空工作区，跳过 `Running`、已接管和受保护的工作区。按钮上的数字为已结束的工作区数量，清理后会提示实际删除和跳过的数量。

概览仅为可见卡片每秒刷新一次，关闭或隐藏窗口时暂停。重启后首次查看时，按需在后台加载待恢复的网页。休眠标签、外部 Chrome 和内置页面显示占位信息。预览仅在本机显示，不会自动将截图发给 Agent。

Agent 控制的网页四周会显示呼吸流光。切到后台、用户接管或任务结束时，流光消失。系统开启「减少动态效果」时只显示静态彩边。

接管已打开的页面时，在同一 MCP 连接上依次调用 `browser_space` 的 `{"op":"tabs"}` 和 `{"op":"attach","tabId":"目标标签 ID"}`，用返回的 `space` 调用 `browser_page`。仅列出标签不会进入接管。接管成功后，页面在前台时持续显示流光和控制条，空闲时也保持显示。完成后用 `{"op":"finish","space":"返回的任务 ID"}` 释放控制权。接管已有页面不创建工作区，也不授予删除权限。

旧版 `/sse` 的 `execute_js` 和 `cdp_command` 也要求同一连接通过 `attach` 或 `create` 取得该标签的控制权。用户接手、取消控制、任务结束或连接断开后，服务拒绝后续注入。交还后原连接可继续。已经发给页面执行的脚本及其产生的副作用无法撤回。

任务页面底部居中显示控制条。点击「接管浏览器」会中止当前批次，暂停该工作区的读取和输入。用户完成登录等操作后，点击「交还 Agent」并通知 Agent 继续。原来的批次不会重放，已完成的网页操作也不会撤销。多任务或有后台任务时，可从窗口底部的 Agent 菜单切换任务。

「取消控制」和 `finish` 会释放控制权，保留工作区和标签。HTTP 会话收到 DELETE 或空闲 30 分钟、旧 SSE 连接断开或服务关闭时也会释放。重连不会自动接管原来的页面。

临时任务完成后，Agent 可以用 `browser_space` 传 `{"op":"delete","space":"s1"}` 直接清理该工作区。调用过 `finish` 后，同一连接也可用原任务 ID 清理。用户点击「取消控制」或连接断开后，删除权限失效。

只有本连接创建且来源为 Agent 的工作区可被清理。用户创建、来源不明、默认或正在接管的工作区均受保护。若用户添加了分组或标签、固定或移走任务标签，Agent 也不能删除该工作区。

## 两个工具

`browser_space` 可以接管已有页面，或新建工作区与受控标签。默认不切换前台，传 `show: true` 则切换过去。每个连接只能使用自己的任务，每个工作区同时允许一个任务，最多同时存在 12 个任务。

| op | 参数与作用 |
| --- | --- |
| `tabs` | 列出已加载的 HTTP(S) 标签，返回 ID、标题、来源站点和当前活动状态 |
| `attach` | 用 `tabId` 接管已有标签，可选 `show`，返回 `space` |
| `create` | 必填 `title` 和 HTTP(S) `url`，可选 `containerId` 和 `show` |
| `containers` | 获取 SessionBox 内置容器的 ID 和名称 |
| `list` | 获取当前连接的任务 ID、标题和控制权 |
| `show` | 用 `space` 切换至任务 |
| `handoff` | 用 `space` 交给用户，等待用户在界面交还 |
| `finish` | 用 `space` 结束任务 |
| `delete` | 用 `space` 清理本连接的临时工作区、任务标签和分屏状态 |
| `save_preset` | 用 `space` 和 `title` 将本任务的成功操作保存为表单流程 |

不传容器时，工作区共享默认浏览会话。若要隔离登录状态，请给不同工作区指定不同容器。暂不支持外部 Chrome 容器。Agent 控制期间，普通新窗口链接会复用任务标签。

### 保存网页流程

从 `attach` 或 `create` 开始，SessionBox 为每个任务在内存中单独记录 `browser_page` 成功执行的标准动作。操作完成后，在同一连接调用以下命令，再执行 `finish`。

```json
{"op":"save_preset","space":"s1","title":"资料查询"}
```

预设会自动从输入、选项、勾选和上传动作生成表单，返回预设 ID、步骤数和字段名。保存不会重放。相同草稿同名重存返回 `created:false`。同一连接可补存最近 12 个已结束的任务。取消、删除或断开连接会丢弃对应草稿。

下次打开同一网站，在「网页调试与录制 → 编辑」刷新预设，核对账号并填写表单。默认停在最后一次点击或 Enter 前，此前的操作仍会真实执行。取消勾选并选择「完整执行」会运行全部步骤。

预设记录页面路径、控件定位和字段选项，不保留原始输入值、文件路径和 URL 查询参数。依赖动态地址、画布、iframe、脚本注入或用户手动完成的步骤可能无法回放。详见 [Skill 操作示例](../.agents/skills/sessionbox/references/workflows.md)。

### 断点续跑与异步提交

回放失败时，保留原表单和标签，排除遮挡等问题后点「从第 N 步继续」。后续会跳过已完成的上传与填写，在提交前重新核对已填字段。断点绑定原标签、预设及表单参数，仅在内存中保留 30 分钟。放弃断点会解锁表单，不会自动重跑。

常见发布按钮会等待上传及发布结果。也可在 `save_preset` 时用 `completion` 指定站点的成功提示、失败提示、处理中提示或同源结果页，详见 [配置示例](../.agents/skills/sessionbox/references/workflows.md#异步提交与断点)。已点击提交后，等待超时可点「继续等待结果」，只检查网页，不会重复提交。到达结果页不代表作品已通过审核。

### Agent 鼠标

接管期间，前台任务页始终显示 Agent 指针。用户接手时指针消失，交还 Agent 后恢复并沿用本次任务的配置。`create` 和 `attach` 都支持以下可选参数。

| 参数 | 默认值 | 作用 |
| --- | --- | --- |
| `humanize` | `true` | 点击前沿曲线移动。设为 `false` 时直接定位，关闭等待微动，指针仍常驻 |
| `cursorSpeed` | `1` | 移动速度倍率，范围 0.5 至 2，数值越大越快 |
| `idleMotion` | `true` | 等待时仅让可见指针轻微移动，不触发网页悬停、点击或滚动 |

例如，以下请求接管已有页面，保留点击轨迹、提高移速并关闭等待微动。

```json
{"op":"attach","tabId":"目标标签 ID","cursorSpeed":1.5,"idleMotion":false}
```

### 操作页面

`browser_page` 的 `click` 和兼容接口 `cdp_command` 的 `Input.dispatchMouseEvent` 按下操作都使用本次接管的鼠标配置。任意网页脚本直接调用 `element.click()` 时不生成轨迹。

`browser_page` 传 `space` 读取主文档可视区，可选传 `url` 先导航。用最近一次快照中的 `ref` 或 CSS 像素坐标 `x,y` 定位。页面变化、重新读取快照或用户接管后，应重新获取引用。以下示例的 ID 和引用要换成实际返回值。

```json
{
  "space": "s1",
  "actions": [
    { "op": "fill", "ref": "@1.0", "text": "杭州", "label": "填写城市" },
    { "op": "click", "ref": "@1.1", "label": "查询天气" }
  ],
  "limit": 800
}
```

- 支持 `move`、`click`、`fill`、`file`、`select`、`check`、`press`、`scroll`、`wait`。上传、原生下拉框和复选框用 `ref` 定位，`text` 分别传本机文件绝对路径、选项值或字符串 `"true"` / `"false"`。按键用 `key`，支持 Enter、Tab、Escape、Space、Backspace、Delete、方向键、Home、End 和 PageUp/PageDown。滚动用 `dy`，向下为正。短等待用 `ms`，上限 3000。
- 每批最多 16 步，按顺序执行，遇错即停。不同工作区可并行，同一工作区一次执行一批。单批最多 25 秒。
- 默认每批只返回一次文本快照，正文限 2400 字符，`limit` 范围为 80–12000。只需执行时用 `view: "none"`。画布等场景可用 `view: "image"` 在后台取 JPEG 和 CSS 视口尺寸。若页面没有可用画面，可调用 `browser_space` 的 `show` 后重试，或继续读取文本。元素引用暂不穿透 iframe。
- 精简入口只发布两个工具。接管沿用 `browser_space`，无须再加载旧版的 25 个工具。客户端缓存、按需发现和页面内容都会影响实际用量。

运行 `pnpm test:node` 检查协议与控制权。运行 `pnpm exec electron "scripts/mcp-electron.ts"` 在隔离的本地 HTML 页面验证两种标签宿主的输入和轨迹清理。
