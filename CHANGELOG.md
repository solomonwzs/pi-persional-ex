# Changelog

## [Unreleased]

- 新增 `ex-task.summaryMaxTokens` 配置每次摘要请求的输出上限；缺省不设置扩展级限制，移除固定 4096 上限。

- 后台 working indicator 展示累计任务 tokens，探索压缩阶段单列 compression tokens；按完整响应更新，不估算未结束请求。

- 摘要响应新增逐请求诊断（task.md / summary-events.jsonl），记录停止原因、部分文本和用量；摘要失败保留已报告用量，诊断不进入主上下文。

- 新增模型工具 `ex_task`：按需拆分大型任务，串行排队执行并返回原样最终答案及探索摘要；禁止子任务递归调用，支持取消，沿用 SDK/权限/完整文档和折叠统计展示。

- 修复 `/reload` 先重建历史消息、后注册子功能导致 ex-task 折叠块与最终答案混排的问题，使用提前注册的轻量渲染代理并保持功能 opt-in。
- `ex-task` 折叠块标题显示任务累计 tokens、压缩后回传内容估算 tokens 和总耗时；统计仅保存在 details/文档并由 renderer 展示，不进入消息正文。
- `ex-task` 结果展示改为默认折叠的摘要/文档路径块，全屏 TUI 点击元信息区块任意位置独立切换，不响应全局 Ctrl+O；完整最终答案始终展开并放在最后。
- `ex-task` 增加独立后台任务动画与状态说明；最终答案原样回传，只压缩中间探索过程，过程压缩失败仍保留完整结果。
- 新增默认关闭的 `ex-task` 子功能：通过 SDK `createAgentSession()` 创建后台子 agent，继承原生会话快照执行任务，完整过程写入独立文档，摘要直接追加到当前分支；支持状态查询与取消、工具/MCP/skills 独立加载及权限询问转发，不创建或切换分支。

- 合并 `pi-image-model-adapter` 为默认关闭的子功能，统一配置图片描述与生成模型，保留环境变量覆盖、参考图及自定义 OpenAI 图片接口。
- 工作指示器不再设置状态栏信息；hello 和工作指示器提示语统一使用英文。

- 新增默认关闭的 `working-indicator` 子功能，支持配置初始模式、动画间隔 `intervalMs`、自动跟随主题配色、命令切换及会话结束恢复默认。

- 改为单一扩展入口和懒加载子功能注册表，所有子功能默认关闭。
- 支持 `pi-persional-ex.json` 全局配置与受信任项目覆盖，使用 `enable` 控制开关。
- 将 hello 示例改为子功能，添加配置校验、开关及优先级测试。

## [0.1.0] - 2026-11-20

- 初始化 pi package 结构（`extensions/`、`package.json`、`tsconfig.json`）。
- 添加示例扩展 `extensions/hello.ts`：`hello` 工具、`/hello` 命令、`session_start` 通知。
