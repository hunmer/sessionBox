---
name: sessionbox
description: 用 SessionBox 操作已打开的标签页、并行浏览多个工作区、读取页面、与用户交接控制权，分析网页逻辑、执行和保存参数化 JS 脚本，或把网页操作保存为表单流程。用户指定 SessionBox 或需要复用其中的登录态时使用。优先 MCP，未安装或未连接时自动改用本机 HTTP。
---

# SessionBox

1. 查找 SessionBox 的 `browser_space` 和 `browser_page`，工具名可能带服务前缀。两者可用时按 [MCP 工具](references/mcp.md) 操作。
2. 工具缺失、未配置或连接不可用时，直接按 [HTTP 备用方式](references/http.md) 调用本机服务，无需先安装 MCP。若操作结果不明，先核对页面，禁止自动重放提交。
3. 用户指定已有页面时，先 `tabs` 再 `attach`。独立任务用 `create`。取得控制权后才能操作页面或注入代码。用户接手时立即停下，等界面交还后重新读取页面。
4. 调试页面时按 [调试工具](references/mcp.md#调试工具) 使用 `browser_network`、`browser_source` 和 `browser_debugger`。命中断点后先查状态，再单步或恢复，不重复网页操作。
5. 用户要用 JS 复现操作时，按 [脚本录制](references/mcp.md#脚本录制) 使用 `browser_script`，核对校验结果后保存。要生成表单时，按 [保存流程](references/workflows.md) 使用标准动作，核对结果后调用 `browser_space` 的 `save_preset`。
6. 完成时用 `finish` 保留页面。仅用 `delete` 清理本会话创建且已用完的临时工作区。不得删除用户工作区，也不得换接口绕过控制权、权限或用户取消。
