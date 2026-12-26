# MV3 兼容边界

[兼容清单](MV3-API-INVENTORY.md)记录权限与 API 缺口。通用实现不能依赖某个扩展 ID、站点或脚本内容。MV2 保留 Chromium 原生消息机制，MV3 的扩展页和 USER_SCRIPT 通过桥接联系 worker。

- 相同扩展可同时安装在多个 Session 中。全局 IPC 入口按发送方 Session 分发给各自的 ExtensionContext，Port 还绑定来源 frame。DOM fallback 的收发监听器要分离，避免消息回送。
- 首条消息同时等待 worker running 和 listener 注册。worker 已在启动时，重复调用 startWorkerForScope 可能被拒绝。固定延迟无法保证 ready。
- USER_SCRIPT 缺少原生扩展上下文，不能向隔离世界直接传入主页面对象。注入时先绑定原生 executeScript，防止包装后递归。

[脚本与消息测试](spec/chrome-userScripts-spec.ts)和[标签页测试](spec/chrome-tabs-spec.ts)覆盖已实现路径。仍需实机验证首个内联脚本前的 document_start、同一扩展跨 Session 隔离、worker 重启与多 frame 跨导航后的寻址和清理、无接收方及多个响应方的错误语义。升级时确认 popup 和脚本可与 worker 双向通信。诊断日志只需生命周期和关联 ID，排除脚本正文、令牌及用户内容。
