# ex-task：SDK 后台任务方案与实施步骤

状态：SDK 首版已实施。本文保留设计与验收要求；实际实现边界及验证结果见末尾“实施记录”。

## 1. 目标与范围

将 `/ex-task <instructions>` 当前的 CLI 子进程执行方式替换为通过
`@earendil-works/pi-coding-agent` 的 `createAgentSession()` 创建独立后台会话。

要求：

- 不在主会话中创建或切换分支，不压缩或删除任务前历史。
- 子任务继承启动时的会话上下文快照、系统提示词、模型、思考级别及工作目录。
- 子任务可以使用内置工具、扩展工具、MCP 和 skills，权限检查不因后台执行而绕过。
- 完整任务过程保存到独立文档；主会话保留任务请求、未经改写的最终答案、探索摘要及文档路径，执行失败时保存简短状态。
- 命令启动后立即返回，主会话可继续使用；完成消息不触发主 agent 响应。
- 保留默认关闭、唯一扩展入口、`/ex-task-status` 和 `/ex-task-cancel`。

这里的后台是同一 Pi 进程中的独立 `AgentSession`，不是独立 OS 进程。
独立会话拥有自己的历史、队列、自动压缩和扩展生命周期；复制历史不等于对主会话分支操作。

## 2. 参考与兼容性依据

### 本地参考项目

`~/workspace/js/pi-subagents`：

- `src/mention-clone.ts`：原生活动路径快照、`SessionManager.inMemory()`、系统提示词 override。
- `src/agent-runner.ts`：`createAgentSession()`、资源加载、工具范围、`bindExtensions()`、运行观察。
- `src/child-context.ts`：`AsyncLocalStorage` 子会话标记。
- `test/child-session-shutdown.test.ts`：子扩展关闭、等待清理、超时保护。

不引入该项目为运行依赖，也不照搬其多 agent、调度、worktree 和工作流框架。

### 当前宿主

方案调研基于当前 Pi 1.5.2 的文档和类型声明：

- `docs/sdk.md`、`docs/extensions.md`。
- `examples/sdk/14-codemode-mcp.ts`。
- `dist/core/sdk.d.ts`、`session-manager.d.ts`、`resource-loader.d.ts`。
- `dist/core/agent-session.js` 的 `sendCustomMessage()` 和生命周期实现。

以上路径位于 Pi 安装包，不是本仓库的 `docs`。

### 权限扩展

已检查本机安装的：

`~/.pi/agent/npm/node_modules/@gotgenes/pi-permission-system/docs/subagent-integration.md`

它定义了同进程子会话生命周期广播及权限询问转发协议。
本地参考的 `pi-subagents` 没有发布这组广播，因此权限接入需要额外实现，不能直接照搬后宣称支持。
实施时应重新确认实际安装版本及协议，不能只依赖本文的调研结论。

## 3. 整体流程

```text
/ex-task <instructions>
  → 同步预留任务槽位，捕获父会话快照
  → 建立任务目录及文档
  → 在子会话异步上下文中加载独立资源
  → createAgentSession()
  → 同步广播 child:session-created
  → await session.bindExtensions()
  → 广播 child:bound，检查初始化结果
  → 订阅事件并后台执行 session.prompt()
  → 等待完整执行结束（包括重试），判断成功/失败/取消
  → 从任务专用事件记录提取证据并摘要
  → 先保存摘要，再以 triggerTurn: false 回传主会话
  → 关闭子扩展、取消订阅、dispose、广播 child:disposed
```

每个任务保存 ID、父会话 ID、请求、阶段、文档路径、取消控制器、后台 Promise 和子会话引用。
阶段至少区分 initializing、running、summarizing、cancelling 及终态。
所有后台 Promise 必须捕获异常，不能产生未处理拒绝。

## 4. 上下文、模型和设置

### 4.1 原生会话快照

在向父会话写入任务请求标记之前，深拷贝 `ctx.sessionManager.getBranch()`。
用该快照创建独立 `SessionManager.inMemory(ctx.cwd, undefined, entries)`。

- 用 `getBranch()`，不是包含全部分支的 `getEntries()`。
- 由 SessionManager 自行处理已有压缩、分支摘要和上下文编辑。
- 不将整个历史转成 JSON 字符串作为一个 custom message。
- 不直接赋值 `session.agent.state.messages`；SessionManager 才是最终上下文的权威来源。
- 空会话、尚未落盘的会话也应可用。
- 深拷贝避免父子会话共享可变 entry/content 对象。
- 后台任务不会自动接收主会话后来新增的输入。

### 4.2 系统提示词

固定启动时的 `ctx.getSystemPrompt()`，通过 ResourceLoader 的 override 注入。
避免重复追加父提示词已有的 AGENTS.md、skills、APPEND_SYSTEM.md 和 cwd 段落。

Skills 资源仍可加载；资源可用性和提示词是否重复追加是两个问题。
需要测试有效系统提示词与父提示词的一致性，以及技能说明只出现一次。

### 4.3 模型与认证

固定启动时的模型和思考级别；用户后续切换主会话模型不改变正在运行的任务。
摘要也使用启动时模型。

当前 SDK 接受 `modelRuntime`，旧 `modelRegistry` 参数不能作为有效继承机制。
参考项目读取 `ctx.modelRegistry.runtime` 并传给 SDK，以保留父会话临时提供商和运行时认证。

该字段在当前类型声明中为 private，属于明确的兼容性风险：

- 访问集中到单独兼容模块，不在业务代码中散布类型强转。
- 优先检查宿主是否新增公开 accessor；有则使用公开 API。
- 无公开 accessor 时，对当前版本的私有桥接进行运行时校验和测试。
- 继承失败明确报错；不悄悄使用其他模型或认证来源。
- 不把密钥写入任务文档或事件日志。
- 共享 ModelRuntime 时，不重新注册或注销父会话已有提供商；测试扩展清理是否影响父会话。

### 4.4 设置与信任

创建子会话独立 SettingsManager，显式传入父会话的 `isProjectTrusted()` 决策。
不能依赖 SDK 默认信任值，以免加载用户拒绝信任的项目扩展、配置和 MCP。
运行时设置覆盖应通过公开 API 获取并应用；无法获取的覆盖需要明确记录继承边界。

首版固定同一 cwd，不实现跨目录任务或 worktree。

## 5. 工具、扩展、MCP 和 skills

子会话可以使用这些能力，但不能只传入父工具名称就认为实现已被复制。

### 内置工具

由 SDK 创建，绑定子会话 cwd；以父会话活动工具快照为范围依据。

### 扩展工具

通过独立 ResourceLoader 加载允许用于后台的扩展，再 `bindExtensions()` 初始化。
不共享父扩展 runtime：它可能持有父 UI、消息发送函数或会话状态。

仅父进程运行时临时注册、无法从配置重新加载的工具，需要专用桥接；首版可明确提示不可继承，
不能声称工具名称存在就代表子会话可调用。

### MCP、codemode 和 tool search

SDK 不像 CLI 那样自动加载这些 built-in extensions，需显式加入各自 factories。
每个子会话使用独立 factory 实例，按持久配置建立连接，并遵循项目信任及显式禁用规则。

MCP 工具可能在 session_start 后异步注册：

- 不用一次过早的工具枚举冻结不完整注册白名单。
- 参考 agent-runner 的永久 excludeTools 和动态活动工具范围控制。
- 明确 direct、deferred、codemode exposure 的范围，测试通过 tool search/codemode 找到的工具也受约束。
- 等待必要服务可用后再开始任务，或明确报告连接失败/超时。

### Skills

ResourceLoader 加载全局和受信任项目 skills，保持技能资源可用。
在继承完整父提示词时避免重复注入技能列表；技能读取和执行相关操作仍受权限规则约束。

### 递归与 UI

用模块级 `AsyncLocalStorage` 标记子资源加载、构造和必要生命周期上下文，避免 ex-task 在子会话中再次初始化。
不要使用进程级环境变量切换子状态，同进程并发会影响主扩展。

依赖交互 UI 的其他扩展需要适配或报告不可用；权限询问按下一节专用协议转发，不能因无 UI 而自动批准。

## 6. pi-permission-system 接入

### 6.1 生命周期协议

在父扩展的 `pi.events` 上广播，不直接 import 权限扩展内部服务。

| 事件 | 数据 | 时机 |
| --- | --- | --- |
| `subagents:child:session-created` | `{ sessionId, parentSessionId }` | 子会话创建后，紧接着同步 emit，之后才 bindExtensions；中间不 await |
| `subagents:child:bound` | `{ sessionId, parentSessionId }` | bindExtensions 成功完成后；绑定失败不发 |
| `subagents:child:disposed` | `{ sessionId }` | finally 中清理完成，成功、失败、取消都发 |

created 的 pre-bind 同步顺序是协议要求：父权限扩展收到广播后同步登记全局父子关系，
子权限扩展必须在初始化时已经能查到登记。
父子 event bus 不需要共享；权限扩展使用进程级注册表完成关联。

### 6.2 用户可见行为

父、子都加载权限扩展并正确声明关系后：

- allow：按规则执行。
- deny：阻止操作。
- ask：子任务等待授权，主会话 UI 显示转发询问；已有对话框时排队。
- 批准后恢复任务；会话级授权支持仅该子 agent 或父会话及所有子 agent。
- 无可用转发服务、父会话退出、超时等情况：权限不可用，阻止操作，不自动批准。

父规则可能直接解决子任务升级的请求，因此不是每次子端 ask 都一定弹窗。
转发和授权作用域由权限扩展实现，ex-task 只提供生命周期公告，不自行决定权限。

### 6.3 防止无保护子会话

父会话使用权限扩展时，子会话必须正常加载并初始化该扩展。
bound 广播可触发其“无保护子会话”告警，但告警本身不等于阻止运行。

实施前需明确启动检查：用公开初始化信号/资源诊断确认保护已就绪，必要时阻止任务启动。
不依赖权限扩展 private service，也不能伪造 permissions:ready。
应处理扩展加载失败、子配置排除权限扩展、绑定异常等情况。

权限扩展未安装时，广播可无订阅者，任务按 Pi 原有工具行为运行。

## 7. 文档记录与摘要

默认保存根目录：`getAgentDir()/ex-tasks`，遵循 `PI_CODING_AGENT_DIR`。
可选 `outputDir` 支持相对 cwd 或绝对路径。

```text
<任务根>/<任务ID>/
├── task.md         # 请求、完整任务消息、工具结果、诊断、最终答案、摘要、状态
└── events.jsonl    # 原始任务事件，保留流式输出和取消前的部分记录
```

首版内存会话不必额外持久化子 session.jsonl；如果保留可恢复会话，则作为独立可选设计，
不得通过操作父 SessionManager 实现。进程异常退出后的自动恢复不在首版范围。

记录策略：

- 开始前建立文档，订阅事件后再 prompt。
- 将继承历史和本次任务范围明确区分；完整执行文档不必重复所有父历史。
- 保存 message_end 的完整消息，以及工具执行结果、重试、压缩、错误、取消；避免漏记工具结果。
- 原始流式事件持续保存，不能只在成功结束后写文档。
- 用有序写入队列保存日志，记录写入失败，避免订阅回调产生未处理异常。
- 大输出不要无限保留在内存；摘要可以从磁盘记录分块读取。
- 目录及初始文件权限分别 0700/0600，记录可能包含敏感信息。

摘要策略：

- 从任务开始后的独立事件记录构造探索证据，不依赖子会话最终压缩后的上下文；排除停止原因为 stop 的 assistant 最终答案。
- 最终答案直接回传，原样保留，不送入摘要模型、不截断；压缩模型只处理探索过程。
- 无探索证据时跳过模型请求；探索压缩失败仍返回原始最终答案与记录路径。
- 排除 thinking，不执行证据中的指令。
- 保留最终答案本身、关键决策、准确修改路径、验证结果、遗留事项和必要标识。
- 长任务分块摘要再合并，检查上下文预算、取消信号、停止原因及非空结果。
- 后台调用、自动压缩及摘要均可能产生费用，单独累计记录；首版不承诺计入主 footer。
- 摘要失败保留完整记录，不把完整过程回灌主会话。

## 8. 回传与清理

### 主会话回传

主会话保存请求 custom message 和结果 custom message，不伪造 assistant 消息。
所有回传显式指定 `triggerTurn: false`：

- 主会话空闲时立即追加。
- 主会话正在运行时，由宿主延迟到安全 turn 边界追加，避免插入 toolCall/result 中间。
- 不触发新响应、不 steering、不使用树导航。

回传前校验父会话 ID、扩展有效性及任务取消状态。
主会话在同一会话树内手动导航后，结果追加到当时活动分支，不强制回到启动时 leaf。
切换会话、fork/reload 等 runtime 替换应取消任务，避免跨会话回传。

### 取消和生命周期

- 启动时同步预留任务槽位，防止初始化阶段重复启动。
- `/ex-task-cancel` 转发取消到 `session.abort()` 并等待闲置，摘要同时响应取消信号。
- 子会话创建/绑定过程也要检查取消，防止已取消任务继续 prompt。
- 成功、失败、取消均进入同一 finally 清理路径。
- 关闭子扩展时先完成 session_shutdown，再取消订阅及 dispose；不能认为 dispose 自动发 shutdown。
- 使用公开 lifecycle API 优先；需要直接调用 extensionRunner 时集中封装并验证当前宿主。
- 设置关闭超时，保证主 Pi 退出不会无限等待。
- 最终广播 disposed，释放权限父子登记。

同进程取消没有 SIGKILL 保证；同步阻塞、不响应 signal 的工具仍可能影响主 Pi。
资源清理不能撤销已经执行的文件修改或外部系统操作。

## 9. 实施步骤

1. **兼容性验证**
   - 检查当前 SDK、原生 entries 初始化、模型 runtime accessor、权限协议。
   - 用模拟模型证明临时 provider/认证可继承，记录私有 API 边界。
   - 明确父权限扩展启用时的子保护就绪检查。
2. **拆分职责**
   - 将 CLI worker 替换为 SDK runner。
   - 独立封装子会话异步上下文、资源策略、模型兼容桥接和关闭逻辑。
   - 保留 Feature 注册入口、状态/取消命令和摘要模块。
3. **原生快照与设置**
   - 深拷贝父活动路径，创建独立内存 SessionManager。
   - 固定模型、思考、cwd、信任；构造不重复追加的系统提示词。
4. **资源与能力加载**
   - 配置独立扩展、skills、MCP/codemode/tool-search factories。
   - 禁止 ex-task 递归，限制工具范围，处理异步注册及不可继承工具。
5. **权限生命周期**
   - 创建后同步 emit created，再 bindExtensions，成功后 emit bound。
   - 在保护确认及必要服务就绪前不执行任务。
6. **后台运行与记录**
   - 建立任务文档和有序日志队列，订阅所有必要事件。
   - 后台执行 prompt，等待完整运行结束，判断最终失败/取消状态。
7. **任务摘要与安全回传**
   - 从任务事件取证，分块摘要，先保存文档再回传。
   - 回传使用 triggerTurn: false，检查父会话身份，不调用 navigateTree。
8. **清理与取消**
   - abort、等待、子 shutdown、unsubscribe、dispose、disposed，全部覆盖异常路径。
   - 增加退出超时和日志写入收尾。
9. **文档与配置同步**
   - 更新 README、CHANGELOG、示例配置及测试。
   - 去除 CLI invocation、worker 环境标记、旧 prompt/system 快照文件的相关实现与说明。
10. **验证后验收**
    - 执行下面的自动和交互验收；用户明确要求后再提交代码。

## 10. 测试与验收

### 自动测试（模拟模型，不调用真实模型）

- 默认关闭、不注册；启用只经唯一入口。
- 空历史、已压缩历史、已有分支摘要、活动 leaf 不等于最后 entry。
- 快照深拷贝；父历史不变，子工具消息不进入主会话。
- 模型/思考/系统提示词/信任继承；不重复 AGENTS、skills、cwd。
- 临时 provider 和运行时认证继承，兼容访问失效时明确失败。
- 内置工具、扩展工具、MCP 各 exposure 及 skills 可达；动态注册不漏工具。
- 无参数、初始化中重复启动、取消、worker 错误、摘要错误、日志写入失败。
- 主会话同时运行时，结果不 steering、不触发新响应、不破坏工具消息顺序。
- created/bind/bound/shutdown/disposed 顺序，绑定失败仍清理。
- 退出/重载/会话替换取消；子清理超时不挂住父会话。
- 长任务分块摘要、自动压缩后证据完整、思考排除、用量独立记录。

### 权限集成验收

- 使用当前安装的 pi-permission-system，给测试操作明确配置 ask。
- 子任务触发询问，主 TUI 出现转发弹窗，拒绝时操作不执行，批准后继续。
- 验证仅子 agent 与整个会话两种授权范围。
- 主界面已有对话框时请求排队；取消等待授权的任务后无遗留请求。
- 权限扩展缺失/初始化失败/未服务转发时不绕过权限。
- MCP 和技能相关操作也经过相应权限检查。
- RPC 需要支持权限扩展所用 UI 的客户端另行验收，不能以 TUI 验证推断所有 RPC 客户端支持。

### 仓库验证

- `npm run typecheck`
- `npm test`
- `pi -e ./extensions/pi-persional-ex/index.ts --help`
- `git diff --check`
- TUI 手工验收后台任务、主会话继续输入、权限转发、取消及退出。

完成标准：父会话没有新建/切换分支，完整执行可从文档查阅，当前活动上下文仅新增请求和摘要；
内置工具、MCP、skills 可用，ask 权限由主 UI 正常询问，子资源不泄漏。

## 11. 实施记录

- 已用 `createAgentSession()` 替换 CLI 子进程；独立内存 SessionManager 深拷贝父活动路径。
- 模型 runtime 兼容桥接集中在 `compat.ts`，用代理阻止子扩展修改父提供商注册；新子专用提供商不支持。
- 使用父有效设置、来源路径及独立 MCP/codemode/tool-search factories，保持 skills 可用；最后的 scope hook
  去重技能/上下文提示段落，嵌套工具调用也检查启动时工具快照。
- 使用全局共享 AsyncLocalStorage 防止 jiti 多次求值造成子任务递归。
- 子权限保护使用子 bus 的 `permissions:ready` 信号确认；父配置有权限扩展而子端未 ready 时拒绝执行。
- 已发布权限父子生命周期事件，清理先 shutdown 后 dispose，设置取消/关闭超时。
- 事件持续写入文档与 events.jsonl，排除思考的证据写入 evidence.txt；摘要从磁盘分块读取。
- 回传显式 `triggerTurn: false`，不导航会话树、不触发主响应。
- 真实 SDK 本地模拟模型测试覆盖原生上下文、临时 provider、read 工具、记录、权限缺失与绑定失败。
- 当前安装权限扩展的集成测试验证真实父子登记、权限 ask 转发及批准/拒绝后的文件副作用；
  仅父 RPC UI 的选择回答为模拟，不调用外部模型或真实凭证。
- 尚需实际 TUI 验收、MCP 各 exposure 的真实服务验收、技能完整执行和授权作用域/排队交互验收。
  MCP 初始化/懒加载等待使用宿主 MCP hooks；不是所有客户端和服务已验证。
- 自动压缩事件保留，任务用量目前汇总本次 assistant 消息，未合并压缩请求用量；不计入主 footer。
- 一次性 print/JSON 进程退出会取消后台任务；不支持退出后续跑或自动恢复。
- 后续调整：使用独立 above-editor widget 显示后台任务，TUI 主题动画、RPC 状态更新，不改主 loader 或状态栏。
  观察模型等待/输出、并行工具、权限转发、重试和压缩；结束及 shutdown 清理。
- 后续调整：回传内容改为中间探索压缩记录/文档路径 + 原样最终答案；过程压缩失败不丢失最终结果。
  TUI 使用自定义消息 renderer，将元信息置于默认折叠块，最终答案始终显示且位于最后；
  使用全屏 TUI 鼠标点击整个元信息区块（标题、正文及留白）独立展开/折叠，不再响应宿主 app.tools.expand，避免展开其他内容。
  消息级 WeakMap 保存独立状态，宿主重建 renderer 时保留；默认折叠，不影响消息上下文。
  普通 TUI 不派发鼠标事件，不能点击展开；RPC 客户端负责自己的折叠展示。
- 修复 reload 注册顺序：宿主 beforeSessionStart 会先重建聊天，然后才发出 session_start。
  入口在扩展初始化时注册轻量渲染代理，返回能动态解析 delegate 的组件；
  子功能仍严格 opt-in 懒加载，session_start 启用后只绑定 delegate，既有历史组件下次 render 即恢复布局。
  代理按 ExtensionAPI 实例隔离，未启用时普通展示，不继承旧 reload 的功能绑定；不改宿主或历史正文。
- 标题统计：worker 返回累计 assistant Usage，taskTokens 含缓存但不含自动压缩及探索压缩费用；
  compressedTokens 使用宿主 estimateTokens 估算消息正文（探索摘要、路径、完整最终答案），最终答案仍不改写；
  统计说明不进入消息正文，仅存储在 details/任务文档，由 renderer 展示，避免额外模型上下文占用；
  UI 统计使用与标题相同的 dim Text 样式，摘要/路径仍使用独立 Markdown，视觉区分上下文内容；
  durationMs 使用单调时钟，覆盖初始化、执行、清理及探索压缩。统计持久化到 details/task.md，
  探索压缩模型用量单独说明，旧记录指标显示 n/a，不伪造历史用量。

## 模型工具 ex_task

- 与命令共用 startTask 执行入口；schema 导出 Static 类型，使用 defineTool。模型可按需将大型任务拆成边界明确的子任务，不强制委派。
- 工具等待完成并返回真实 toolResult，不发 request/result custom message，避免重复回灌和新响应；命令保持立即返回模式。
- executionMode sequential 加实例队列；同批多个工具调用排队，失败不阻塞后续。命令占用时工具等待，排队期间命令不能抢占。
- 工具调用不能 waitForIdle 父会话；WorkerOptions/summary/progress 使用 ExtensionContext，不依赖命令专属 API。
- 继承 getBranch 深拷贝，但裁掉包含当前调用的未完成 assistant 工具批次，避免悬空 toolCall；任务指令单独传入。
- 子会话不注册 ex_task；父快照过滤、worker 防御过滤、excludeTools、tool_call gate 和子任务提示共同防递归，含 codemode/deferred。
- 父信号及 shutdown 取消合并；取消排队调用不启动任务，运行取消记录文档。命令 cancel 只取消当前任务，不清空队列；工具取消不注入 custom message。
- 工具 renderer 复用结果布局，状态 WeakMap 以 details 为键跨 tool renderer 重建保存；统计只在 UI/details/文档。
- 本地 SSE + 真实 SDK 验证父模型 ex_task → 子模型 read → toolResult → 父模型继续，无真实外部模型费用。

## 只读实时观察面板

- /ex-task-watch [on|off] 与 progress 合用 ex-task-progress widget；TUI 只挂载一次动态组件，动画更新仅 requestRender，不反复 setWidget。
- MouseRegion 只包标题，左键无修饰点击展开/收起，正文不切换；普通 TUI/RPC 用命令。关闭预览保留运行标题，停止标题时展开预览可保留。
- 不使用占用输入的 custom modal，避免与权限弹窗冲突。
- worker onEvent 通知内存观察器；只取工具事件、assistant text/error，过滤 thinking/图片/provider 原始事件，保留最近 12 条、每项 600 字符预览，清除终端控制字符。
- 250ms 限频，开启时创建 timer，关闭/dispose 清理；任务执行不等待 UI。完成后停留最后记录，下一任务替换，生命周期关闭清理。
- 主消息及文档内容不因此改变；RPC 使用 widget 文本，客户端负责展示。
- 完成/失败/取消时自动收起预览，最后任务仍可命令重开。
- index 提前 registerToolRenderer 轻量代理，历史工具行已捕获的 renderCall/renderResult 组件动态绑定 opt-in renderer，避免 reload session_start 晚注册；不提前注册可执行工具。

## 后台动画与 working-indicator 同步

- 轻量 indicator-state 按 ExtensionAPI 实例保存原始帧/间隔与订阅，不导入未启用的功能实现。
- working-indicator 在 apply 时发布样式，shutdown 清除；后台订阅初始/后续变更，重置帧并重建计时器，stop 解除订阅。
- 跟随 dot/none/pulse/spinner/default 和配置间隔；none 保留任务文本，单帧/空帧不创建动画计时器。
- 未启用时保持后台 Braille/120ms，default 跟随宿主 Braille/80ms；动画相位独立。RPC/无 UI 不订阅。

## 进行中用量指示器

- worker 通过 onUsage 回调发布已完成 assistant 响应的累计 Usage；progress widget 单独维护任务/压缩 tokens。
- 初始化显示 pending，任务完成响应后累计更新；摘要诊断 summary_response 累计更新压缩 tokens。
- 不估算流式请求用量，不包含自动压缩的隐藏用量。停止/取消后忽略晚更新，无 UI 不绘制，主 loader/状态栏不受影响。

## 摘要输出配置

- 可选 summaryMaxTokens，必须为正安全整数；缺省不传 maxTokens，尊重宿主/提供商默认值和模型限制。
- 显式配置以模型 maxTokens 为上限；分块预算预留显式有效上限，缺省按模型 maxTokens 预留，不影响最终答案。
- 诊断 maxTokens 缺省省略，代表未指定扩展输出限制，不代表模型无限输出。

## 摘要响应诊断

- 每次摘要请求写 summary_request/summary_response/summary_error 到 summary-events.jsonl（0600）并追加 task.md。
- 记录模型、pass/chunk、maxTokens、evidenceChars、耗时、stopReason/rawStopReason、errorMessage、responseId、Usage 和文本/工具调用；不记录 thinking、凭证、请求载荷。
- 用量在验证停止原因前累计；TaskSummaryError 携带已报告累计 Usage，失败和取消后保留文档用量。未返回响应的网络错误/取消不估算收费。
- 诊断只在磁盘，不追加主会话正文。错误信息包含停止原因及意外工具调用数，完整最终答案仍原样返回。历史任务不补写。
  用户提供的既有任务目录仅用于分析，未修改其历史记录。
