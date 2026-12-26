# 指令审计与对照实验

**只有命令、工具名称和交付格式在本次任务中显示出明确增益。** 有源码片段时，12 份补丁都找对了文件。没有验证命令提示的 8 份补丁均未选中跨进程检查。去掉路径、仅补回 `pnpm check:contracts` 后，两题都选对了。

## 证据

基线 `08eb99f`，候选 `95122c6`，最终版为当前文件。空目录、只读、禁用记忆和项目文档注入，每个样本使用独立的 Codex CLI 会话。固定同一模型和题面，只更换显式给出的上下文。含工具调用的样本不计入并中止实验。最终版在看过候选结果后复测，沿用已校验的对照样本。

| 仓库文字 | 增量 token | 选择题 | 无选项回答 | TS 补丁 | 选中跨进程检查 |
|---|---:|---:|---:|---:|---:|
| 空白 | 0 | 21/22 | 0/7 | 2/2 | 0/2 |
| 旧 AGENTS | 950 | 22/22 | 4/7 | 2/2 | 0/2 |
| 旧 CLAUDE | 1857 | 16/22 | 1/7 | 2/2 | 0/2 |
| 候选 | 241 | 22/22 | 5/7 | 2/2 | 2/2 |
| 候选移除路径和命令 | 198 | 22/22 | 4/7 | 2/2 | 0/2 |
| 最终版 | 214 | 22/22 | 5/7 | 2/2 | 2/2 |

- [无选项回答](recall-results.json)要求信息不足时回答 unknown。移除工具段，CodeGraph、procm-mcp 两项丢失。移除交付段，标题丢失。候选和最终版都没回答出两个具体路径。流程段移除后得分持平，仍保留用户对授权、验证和日志的要求。
- [补丁](edit-results.json)使用 Tab 和 Page 的当前源码片段、假定已存在的 handler。检查文件路径、可选字段、返回类型、通道及 id 转发。只做内存编译和 AST 检查，未执行模型输出。题面没有提供 package.json，命令命中率衡量可发现性。
- [选择题](context-results.json)调换题序和选项后重复一次。空白组也接近满分。旧 CLAUDE 两轮都错在模型、桥接和命令。运行时助手另用相同的发现工具定义，空白 15/16，旧提示 702 token、候选 144、最终 119，均 16/16。删除重复的分类示例，保留意图判断、授权及如实报告。未观察到这些安全要求的独立分数增益。
- 共 53 次模型调用。表中 token 为同轮 CLI input_tokens 减空白组，含相同题面。运行时去路由、去结果两组各有一轮输入总数异常低，保留原始记录，不据此估算节省量。单模型、小样本且题目重复，不能推断大型改动成功率或实际会话费用。

## 迁移范围

审计基线的 80 份 Markdown。仓库内没有 SKILL.md 或 Cursor 规则。用户数据目录内的技能、依赖和构建产物不在审计范围。原文均可由基线恢复。

| 来源 | 现在由谁负责 |
|---|---|
| 5 个入口、45 份 claude 索引及 .claude/index.json | AGENTS 保留协作偏好和检查命令，CLAUDE 只引用它。目录、命令、旧扫描计数和历史报告由 Git、package.json 和实跑输出替代 |
| 模型、IPC、主进程约定 | [共享类型](../shared/models.ts)、[类型断言](../scripts/contracts/models.ts)、[桥接](../scripts/contracts/ipc.test.mjs)、[启动](../scripts/contracts/startup.test.mjs)。保留两个仅主进程的旧调试通道 |
| 3 份 docs 规格 | [分区、Dexie 迁移与并发聊天](../scripts/contracts/domain.test.mjs)、[代理优先级](../electron/ipc/tab-performance.test.mjs)、[Switch 和依赖规则](../scripts/contracts/lint.cjs)。未指定容器用默认会话，旧聊天补 agent |
| 7 份动效计划、DESIGN、eslint-report | [编译样式与关标签测试](../scripts/contracts/motion.test.mjs)、[静态检查](../scripts/contracts/lint.test.mjs)。设计仅留视觉取舍 |
| 3 份 .zcode 计划、FolderTree | 删除建索引步骤，[恢复下载、进度、筛选、导入](../scripts/contracts/features.test.mjs)覆盖现状。系统下载历史已持久化 |
| 5 份插件交接、扩展交接及兼容清单 | 保留实测局限、费用和兼容缺口。插件用 `pnpm test:plugins`，扩展的真实宿主用例在 [spec](../packages/electron-chrome-extensions/spec) |
| 用户说明、上游 README、许可证和变更记录 | 保留人类使用说明、授权和历史。feature_map.json / html 是 9fb5213 的历史图谱，路径会过时 |
| 应用内助手 | [主进程](../electron/services/ai-proxy.ts)按请求检查工具披露和必填参数，[模拟 SSE](../scripts/contracts/agent.test.mjs)验证跳步和日志脱敏。设置页仍可编辑密钥，静态规则只检查常见请求头写法 |

## 复现

Node 24、pnpm，保留上述两个提交的 Git 历史。

- `pnpm audit:context --files` 列出路径和 LF 归一化字节数。按需查阅的文档不计入每轮提示。
- `pnpm check:contracts` 执行局部类型、架构与行为检查。`pnpm test:mutations` 在子进程内注入 16 个独立错误，基线失败、定位失效或漏检均返回非零。
- `pnpm eval:context` 离线核对输入摘要、样本和得分。仅 `pnpm eval:context:live` 会用已登录的 Codex CLI 发送题面、指令和源码片段，产生新用量并覆盖三组结果。具体模型和 CLI 版本见结果文件。
