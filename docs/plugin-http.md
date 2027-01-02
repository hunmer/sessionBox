# 插件 HTTP 路由与调试表单

在插件的 `activate(context)` 中注册处理函数。第四个参数描述调试表单，可以省略。SessionBox 自动添加路径前缀 `/api/{插件短 ID}`，停用时移除路由。

```js
module.exports = {
  activate(context) {
    context.http.route('GET', '/items/:id', (req, res, params) => {
      const query = new URL(req.url, 'http://localhost').searchParams
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: params.id, limit: Number(query.get('limit') || 20) }))
    }, {
      description: '查询条目',
      params: [
        { name: 'id', in: 'path', type: 'string', description: '条目编号', example: 'demo' },
        { name: 'limit', in: 'query', type: 'integer', description: '返回数量',
          min: 1, max: 100, default: 20, example: 5 }
      ]
    })
  }
}
```

打开「插件管理 → HTTP 调试」，选择接口后即可发送。上例默认请求为 `GET /items/demo?limit=20`，点击「填入示例」后为 `GET /items/demo?limit=5`。表单校验仅作用于调试窗口，业务处理函数仍需校验外部请求。

调试表单先使用插件声明的默认值，再使用示例和通用测试值。必填图片或文件可直接使用内置的 512×512 测试图，也可换成自己的文件。动态选项加载后优先保留可用值，否则选中第一项。发送前请核对账号、模型及写操作的目标。

任务、作品和文件编号优先复用当前窗口、当前账号成功请求返回的编号。没有记录时会标出示例值，查询实际数据需先取得有效编号。登录令牌需自行填写。豆包 Cookie 导入预填独立测试标记，发送会写入该标记并刷新页面。

批量注册时，`context.http.mount(config => routes)` 的路由表以 `'POST /items'` 等字符串为键，值可以是处理函数或 `{ handler, description, params, form }`。界面只接收可序列化的元数据，处理函数留在主进程。请勿在默认值或示例中放入真实凭据。

| 字段 | 用法 |
| --- | --- |
| `name`、`description` | 请求中的字段名和界面说明 |
| `in` | `path`、`query`、`header`、`body`。省略时 GET 和 HEAD 使用查询参数，其他方法使用请求体 |
| `type` | `string`、`number`、`integer`、`boolean`、`file`、`array`、`object` |
| `required` | 必填标记。路径参数始终必填 |
| `default`、`example` | 按声明的类型提供值。默认优先使用 default，点击「填入示例」优先使用 example |
| `enum`、`min`、`max` | 下拉选项、数字上下限 |
| `items`、`fields` | 数组元素类型和对象子字段列表。聊天消息示例见 `resources/plugins/_shared/http-forms.cjs` |

请求体默认使用 JSON。顶层文件字段使用 multipart/form-data。未声明参数的旧路由仍可使用原始请求编辑器。

## 接入 AI 与在线文档

启用插件后，SessionBox 使用当前注册的路由和参数声明生成在线文档。无需先打开调试面板或导出文件。新增接口和停用插件会立即影响后续请求。

在 HTTP 调试面板打开「接入 AI」菜单。选择「复制提示词」会复制含在线文档地址的提示词。选择「下载文档」会将 Markdown 和 OpenAPI 3.0.3 JSON 快照保存到系统下载目录，保留剪贴板内容。如果工具有「从 URL 导入」功能，可点击「复制 OpenAPI 地址」，该操作不会下载文件。

| 用途 | 以 Midjourney 和默认端口为例 |
| --- | --- |
| 导入 OpenAPI | `http://127.0.0.1:19100/docs/midjourney-api/openapi.json` |
| 阅读调用说明 | `http://127.0.0.1:19100/docs/midjourney-api/api.md` |
| 调用插件接口 | `http://127.0.0.1:19100/api/midjourney-api` |

地址中的端口使用 SessionBox 实际监听端口，插件短名去掉 ID 开头的 `sessionbox.`。文档只读，服务监听本机回环地址。AI 工具需能访问运行 SessionBox 的电脑，云端环境的 `127.0.0.1` 指向云端自身。不要在插件的接口描述、默认值、枚举和示例中写入真实凭据。

## 动态下拉选项

在顶层参数的 `options` 中指定来源。窗口显示名称，发送时使用选中的值。页面匹配 SessionBox 的保存网址和当前网址，包含指定域名及其子域名，已打开页面优先。

```js
params: [
  {
    name: 'x-session-page', in: 'header', type: 'string', description: '账号页面',
    options: { source: 'pages', hosts: ['example.com'] }
  },
  {
    name: 'model', type: 'string', description: '模型',
    options: { source: 'route', path: '/v1/models', kind: 'image' }
  }
]
```

`route` 来源只访问本插件已注册的 GET 路由。默认解析数组或 `data` 列表，使用 `id` 作为提交值。可选的 `kind` 按模型的 `meta.type` 或 `meta.kind` 筛选。切换账号会重新请求模型列表，并携带 `x-session-page`。配置了令牌的插件可填写 Authorization 后点击下拉框旁的刷新按钮。

其他响应格式可指定列表、值和标题字段。例如抖音创作者使用 `{ source: 'route', path: '/v1/accounts', items: 'tabs', value: 'tabId', label: 'title' }`。

## 自定义业务表单

在插件的 `info.json` 中设置 `"defaultBehavior": { "type": "httpDebug" }`。打开插件时，面板优先显示第一个声明了 `form` 的接口。没有业务表单时显示第一个注册路由。每个接口可以同时提供业务表单和标准 HTTP 参数编辑器。

例如，已有生图处理函数 `generate` 时，可以这样声明表单。

```js
context.http.route('POST', '/v1/images/generations', generate, {
  description: '生成图片',
  params: [
    { name: 'prompt', type: 'string', description: '提示词', required: true },
    { name: 'aspect_ratio', type: 'string', description: '宽高比', enum: ['1:1', '16:9', '9:16'] },
    { name: 'seed', type: 'integer', description: '随机种子', min: 0 }
  ],
  form: {
    title: '文生图',
    submit: '生成图片',
    groups: [
      { title: '画面描述', fields: ['prompt', 'aspect_ratio'] },
      { title: '高级参数', fields: ['seed'], collapsed: true }
    ]
  }
})
```

`fields` 按名称引用 `params`，顺序决定排版。表单复用参数校验、动态选项和请求序列化。未列出的字段沿用当前值或默认值，必填字段应显示或由宿主提供。切换到同一接口的标准参数表单会保留已填内容。

需要额外编辑器时，可在 `defaultBehavior` 里用 `workbench` 指定插件页面地址，在 `form.workbenchLabel` 中指定按钮文字。只使用统一表单时省略这两项。

### 图片上传、参数联动和异步任务

以下配置放在路由的 `form` 内。示例复用 Midjourney 已注册的上传、查询和历史接口，完整字段声明见 `resources/plugins/midjourney-api/main.js`。多图字段在路由的 `params` 里声明为 `{ name: 'image_url', type: 'array', items: { type: 'string' } }`，对应的处理函数需要接受 URL 数组。

```js
form: {
  title: '生图',
  submit: '生成图片',
  groups: [
    { title: '描述', fields: ['prompt', 'n'] },
    { title: '构图参考', fields: ['image_url', 'image_weight'], collapsed: true }
  ],
  uploads: {
    image_url: {
      path: '/v1/images/uploads', field: 'image', result: 'url',
      accept: ['image/png', 'image/jpeg', 'image/webp'], maxMB: 12, maxFiles: 4
    }
  },
  showWhen: { image_weight: { field: 'image_url' } },
  task: {
    concurrency: 2, submit: { async: true }, path: '/v1/images/jobs/:id',
    success: ['completed'], failure: ['failed', 'cancelled', 'error'],
    retryNotFound: 4, countField: 'n'
  },
  history: {
    path: '/v1/images/history', limit: 20, titleField: 'prompt',
    reuse: ['prompt', 'n', 'image_url', 'image_weight']
  }
}
```

- `uploads` 为字符串字段或字符串数组添加拖放和文件选择。数组按文件顺序逐一上传，`maxFiles` 限制总张数。某张失败时保留已上传的图片。宿主校验类型与大小，将 Data URL 放入 `field` 指定的 JSON 字段，POST 到上传路由，从返回的 `result` 字段取回 HTTP(S) 地址。用户也能直接粘贴地址。
- `showWhen` 默认判断依赖字段是否非空。也可以写成 `{ field: 'mode', equals: 'custom' }`。隐藏时保留草稿并省略请求值。联动字段应声明为可选。
- `task.submit` 覆盖业务表单中的同名参数，需先在路由 `params` 中声明。标准 HTTP 模式仍可独立测试同步和异步调用。任务编号、状态和百分比默认读取 `id`、`status`、`progress`，可通过同名配置更改字段名。百分比为 0 到 100 的数字，未提供时仅显示状态和等待时间。默认每 3000 毫秒查询一次，最多 150 次，可用 `intervalMs`、`attempts` 调整。`retryNotFound` 控制刚提交时可容忍的 404 次数。`countField` 控制预览数量，原始响应保留完整内容。
- `history` 按插件、路由、账号分别在本机保存最近的任务编号、时间、状态、预览数量和指定标题字段的前 80 个字符。不要用凭据字段作为标题。配置 `reuse` 后，还会保存所列字段的提交值，包括参考图 URL。不要声明密钥等敏感字段。本地不保存图片文件。点击「复用参数」仅填表，账号保持不变。点击历史记录会查询对应任务，不重复提交。停止查询或关闭窗口不会撤销远端任务。移除记录只影响本地列表。配置 `history.path` 后，可以通过「站点作品」查询该账号的远端历史，查询参数为 `limit`。

### 后台并行队列

为异步 JSON POST 表单设置 `task.concurrency` 即可启用主进程队列，支持 1 到 8 个并发任务。宿主按插件、路由和账号分别排队，使用提交时的账号和参数。后台请求使用 JSON 和 `x-session-page`，不会保留前台手填的鉴权头。未配置并发数的表单沿用前台轮询。

- Midjourney 每个账号最多同时执行两个任务。构图、风格各支持四张参考图，主体支持一张。
- 关闭调试窗口不影响已经入队的任务。重开后可查看排队、进行中和已完成任务。排队中的任务可以取消，已提交的任务停止跟踪后，远端仍可能生成并计费。
- 整个 SessionBox 退出时队列停止。已同步至本机历史的远端任务可以重新查询，未提交的任务不会自动重发。

## 预览和账号信息

- 调试窗口以可展开的树展示 JSON，响应头按键和值分两列展示。支持 Markdown、OpenAI 对话及 `text/event-stream` 中的文本、`delta.content` 和 `delta.reasoning_content`。
- 媒体支持图片、视频、音频的直接二进制响应、HTTP(S) 地址、媒体 Data URL 和图片 `b64_json`。单次二进制响应上限为 64 MB，文本超过 16 MB 会截断。大型视频建议返回 URL。
- 图片直链依赖站点登录态时，可在路由元数据的 `imageRoute` 指定已注册的 GET 路径，例如 `/v1/images/files/:id/:index`。图片加载失败时，宿主使用响应中的任务 ID、图片序号和当前账号请求预览。
- 已注册 `GET /v1/sessionbox/account` 的插件在选择账号、手动刷新以及 POST 成功后更新账号信息。支持 `credit.totalCredit`、`power.usable`、`power.total`、`balance`、`member.level`、`member.effective` 和并发数。未提供的字段不展示。

## 默认窗口与实时日志

`defaultBehavior.type` 为 `browserWindow` 的插件共用 SessionBox 顶部工具栏。原插件页面在独立的 WebContentsView 中运行。选择「插件菜单 → 打开 HTTP 调试」会新建窗口并选中当前插件。每个调试窗口独立发送和取消请求。

选择「插件菜单 → 查看日志」可以查看最近的记录和实时新增内容。插件用 `context.logger.info`、`warn`、`error` 写入日志，宿主自动记录注册路由的方法、路径模板、状态码和耗时。请勿记录凭据或请求体。日志窗口最多展示最近 2000 行，清空视图不会删除磁盘文件。

## 外壳账号选择

在插件导出对象中声明 `accountHosts: ['example.com']`。外壳从 SessionBox 匹配保存网址或当前网址符合的页面，并将最终选中的页面 ID 作为 `sessionPage` 查询参数传给插件页面。

```js
const pageId = new URLSearchParams(location.search).get('sessionPage')
const headers = pageId ? { 'x-session-page': pageId } : {}
```

插件外壳和 HTTP 调试窗口共用同一个选择。默认优先使用已打开页面，手动选择后按插件保存页面 ID。切换账号时保持插件页面和表单，刷新账号信息和模型选项。已选页面失效时，重新选择账号或切回自动选择即可。

插件首次加载从 URL 读取 `sessionPage`，后续监听窗口事件，使用最新值发送请求。手动刷新页面时 URL 会带上当前选择。文件型插件可引入 `../_shared/account-view.js`，通过 `onAccountChange` 注册刷新逻辑，使用 `refreshModels` 保留有效选项。自定义页面示例

```js
let sessionPage = new URLSearchParams(location.search).get('sessionPage')
window.addEventListener('sessionbox:account-change', ({ detail }) => {
  sessionPage = detail
  loadAccount()
  loadModels()
})
```

异步刷新需忽略旧账号返回的结果，避免重置提示词和其他输入。

使用标签页 ID 的插件可另外声明 `accountTab: true`。系统仍保存页面 ID，打开时重新匹配该站点的活动标签页，再将标签页 ID 传入 `sessionPage` 和调试参数 `tabId`。
