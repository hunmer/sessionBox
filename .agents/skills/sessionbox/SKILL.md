---
name: sessionbox
description: 用 SessionBox 操作已打开的标签页、并行浏览多个工作区、读取页面、与用户交接控制权，或把已执行的网页操作保存为可填表回放的流程。用户指定 SessionBox 或需要复用其中的登录态时使用。优先 MCP，未安装或未连接时自动改用本机 HTTP。
---

# SessionBox

1. 查找 SessionBox 的 `browser_space` 和 `browser_page`，工具名可能带服务前缀。两者可用时按 [MCP 工具](references/mcp.md) 操作。
2. 工具缺失、未配置或连接不可用时，直接按 [HTTP 备用方式](references/http.md) 调用本机服务，无需先安装 MCP。若操作结果不明，先核对页面，禁止自动重放提交。
3. 用户指定已有页面时，先 `tabs` 再 `attach`。独立任务用 `create`。取得控制权后才能操作页面或注入代码。用户接手时立即停下，等界面交还后重新读取页面。
4. 用户要保存、复用网页操作或生成表单时，按 [保存流程](references/workflows.md) 使用标准动作，核对结果后调用 `browser_space` 的 `save_preset`。
5. 完成时用 `finish` 保留页面。仅用 `delete` 清理本会话创建且已用完的临时工作区。不得删除用户工作区，也不得换接口绕过控制权、权限或用户取消。
