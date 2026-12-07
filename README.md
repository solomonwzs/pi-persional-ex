# pi-persional-ex

一个 [pi coding agent](https://github.com/earendil-works/pi) 扩展，包含多个可独立开关的子功能。
**所有子功能默认关闭**，只在配置明确设置 `"enable": true` 时加载并注册。
目前包含 `hello` 示例、`working-indicator` 工作指示器、`image-model-adapter` 图片适配及 `ex-task` 任务摘要子功能。

## 安装与测试

```bash
npm install
npm run typecheck
npm test

pi -e ./extensions/pi-persional-ex/index.ts # 单次加载
pi install "$(pwd)"                        # 全局安装本地 package
# pi install -l "$(pwd)"                   # 仅当前项目安装
```

包清单只暴露 `extensions/pi-persional-ex/index.ts` 一个入口。
不要再单独加载旧的 `extensions/hello.ts` 或子功能模块。

## 配置

参考 `pi-persional-ex.example.json`，创建名为 **`pi-persional-ex.json`** 的实际配置：

```json
{
  "hello": {
    "enable": true
  }
}
```

支持以下位置，优先级从低到高，按子功能字段合并：

1. `~/.pi/agent/pi-persional-ex.json`（全局；遵循 pi 的 `PI_CODING_AGENT_DIR` 设置）
2. `<项目根目录>/pi-persional-ex.json`（仅受信任项目）
3. `<项目根目录>/.pi/pi-persional-ex.json`（仅受信任项目；目录名遵循宿主配置）

全局启用的功能，可以在项目配置中通过 `"enable": false` 关闭。
文件不存在、缺少子功能项或缺少 `enable` 时默认关闭（若低优先级配置已启用则保留）。
`enable` 必须是布尔值，不接受字符串 `"true"`。未知子功能会忽略并在 UI 中提示；
配置格式错误会报告文件路径，且本次不注册任何子功能。

示例文件**不会自动加载**。实际配置已加入 `.gitignore`。

全局启用示例：

```bash
cp pi-persional-ex.example.json ~/.pi/agent/pi-persional-ex.json
```

项目启用示例：

```bash
mkdir -p .pi
cp pi-persional-ex.example.json .pi/pi-persional-ex.json
```

项目配置需通过 pi 的项目信任检查后才读取。配置在 `session_start` 读取，
修改后执行 **`/reload`** 或重启 pi；会话替换也会重新读取，不在运行中热切换。

## 子功能

| 配置键 | 功能 | 默认 |
| --- | --- | --- |
| `hello` | `hello` 工具、`/hello [名字]` 命令和启用通知 | 关闭 |
| `ex-task` | `/ex-task` 执行任务后，仅保留任务摘要作为后续上下文 | 关闭 |
| `working-indicator` | 自定义工作指示器、`/working-indicator` 命令（仅 TUI） | 关闭 |
| `image-model-adapter` | 图片输入转描述、`generate_image` 工具和状态查询命令 | 关闭 |

关闭时不会导入子模块，也不会注册其工具、命令或事件。

### 工作指示器

参考官方 `examples/extensions/working-indicator.ts`，启用配置：

```json
{
  "working-indicator": {
    "enable": true,
    "mode": "spinner",
    "intervalMs": 80
  }
}
```

`mode` 可选，启用时默认 `spinner`；支持以下模式：

| 模式 | 效果 |
| --- | --- |
| `dot` | 静态圆点 |
| `pulse` | 脉冲动画（120ms） |
| `none` | 隐藏指示器，但不隐藏整个工作提示行 |
| `spinner` | 旋转动画（80ms） |
| `default` / `reset` | 恢复 pi 默认指示器 |

`dot`、`pulse` 和 `spinner` 的颜色始终跟随当前主题的 `accent` 配色，
不提供颜色配置。每轮响应开始或切换指示器模式时重新读取当前主题颜色。
旧配置中的 `color` 字段会被忽略。`default` / `reset` 仍使用 pi 自身的默认样式。

`intervalMs` 可选，用于覆盖 `pulse` 和 `spinner` 的动画帧间隔，单位为毫秒，
必须是 1–2147483647 的整数。不填写时，`pulse` 默认 120ms，`spinner` 默认 80ms。
`dot`、`none` 和 `default` / `reset` 不受此选项影响。
通过命令切换到 `pulse` 或 `spinner` 时，也会沿用配置的间隔。

在 TUI 中使用 `/working-indicator` 查看当前模式，
`/working-indicator pulse` 等命令临时切换，`/working-indicator reset` 恢复默认。
命令切换不会写回配置，`/reload` 或会话替换后重新应用配置初始模式。
会话结束/重载会恢复默认指示器。本功能不设置状态栏信息。
非 TUI 模式不修改指示器；RPC 调用命令时会提示仅支持 TUI。

### 后台任务与摘要

```json
{
  "ex-task": {
    "enable": true
  }
}
```

```text
/ex-task 修复登录错误，运行相关测试，并说明修改内容
/ex-task-status
/ex-task-cancel
```

启用后同时注册模型工具 **`ex_task`**，参数为 `{ "instructions": "…" }`。模型可自行判断大型任务是否需要拆分，
并为每个边界明确的小任务调用该工具。工具等待子任务完成，作为真实 tool result 返回探索摘要、文档路径和完整最终答案，
主模型随后继续整合/验证结果；不会额外注入重复 custom message。多调用串行排队（工具执行模式也标记 sequential），
不并发修改同一工作目录。应在指令中明确目标、约束和验收，依赖前一个结果时分轮调用，不要假设同批兄弟调用的结果可见。
模型调用时去掉当前未完成的工具批次再继承历史，避免将没有 tool result 的父调用复制到子会话。
子会话不注册 `ex_task`，工具白名单/显式排除和 tool_call gate 也禁止它（包括 codemode 嵌套调用）；不会递归拆分任务。
工具调用支持主响应取消和会话关闭取消；排队取消不启动 worker。`/ex-task-cancel` 取消当前运行任务，不清空其他排队任务。

`/ex-task` 通过 `createAgentSession()` 创建同进程独立后台会话并立即返回，继承启动时当前活动路径的
原生历史快照、系统提示词、模型、思考级别、工作目录、项目信任决策及工具范围。当前会话可以继续使用，任务工具调用、
思考和完整试错记录不会进入主会话。任务结束后将**未经摘要的最终答案原样保留**，仅压缩中间探索过程，
把「探索摘要及文档路径 + 完整最终答案」直接追加到当前会话的活动分支。
TUI 将摘要、文档路径等元信息放在答案上方的折叠块，默认折叠。全屏模式下点击元信息区块任意位置（包括正文和留白）独立展开/收起，
不响应全局 Ctrl+O，不影响其他消息。宿主普通 TUI 模式不派发鼠标事件，因此不能点击展开；
需要使用全屏模式，或查看保存的任务文档。
`Background task details` 标题显示任务累计 tokens、压缩后回传内容的估算 tokens（`~`）和总耗时。
任务 tokens 为子会话 assistant 累计用量（包括缓存 tokens，不包含自动压缩请求），不含探索压缩模型消耗；
压缩后 tokens 估算消息正文（探索摘要、路径和完整最终答案），不是摘要模型的生成用量。
统计仅保存在 details 和任务文档中，由 renderer 绘制，不追加到消息正文、不进入模型上下文。
入口提前注册 custom message 与 ex_task 工具行的轻量渲染代理，启用 ex-task 后才绑定实际 renderer；`/reload` 重建的历史结果也能恢复折叠布局，无需退出重入。
展开后的 UI 统计与 `Background task details` 标题使用相同的 dim 样式，区别于进入上下文的摘要/路径正文。
探索压缩模型用量单独保存在展开详情和文档；耗时包括初始化、执行、清理和探索压缩，旧记录缺少指标时显示 n/a。
完整最终答案始终展开并置于最后；折叠只影响展示，不影响模型上下文。RPC/纯文本保留相同内容顺序，
折叠展示取决于客户端支持。
不创建或切换分支、不触发新的主 agent 响应，任务前历史保持不变。

最终答案不送入摘要模型，不截断或改写；探索摘要保留关键发现、决策依据、改动路径、验证证据及遗留事项，
排除思考、重复过程和冗长输出。长过程采用分块压缩再合并；没有探索证据时跳过压缩。
探索压缩失败仍返回完整最终答案及记录路径，不将已成功任务视为失败。后台任务和探索压缩会产生模型费用。

可选配置 `ex-task.summaryMaxTokens`（正安全整数）限制**每次摘要请求**的输出 tokens，例如：

```json
{ "ex-task": { "enable": true, "summaryMaxTokens": 8192 } }
```

缺省时不设置扩展级输出限制（移除原固定 4096 上限），使用宿主/提供商默认输出设置；模型自身的输出和上下文上限仍生效。
显式配置超过模型 maxTokens 时使用模型上限。该项不是整个多轮摘要的累计预算，不限制完整最终答案。
摘要输出预算会参与输入分块的上下文预留计算；调整后 `/reload` 生效。示例文件中的 8192 仅是可选示例，不是缺省值。

运行期间在编辑器上方显示独立后台任务指示器，不占状态栏、不修改主工作 loader。
TUI 使用主题色动画：working-indicator 启用且可用时，跟随它的当前模式和间隔（包括命令切换）；
`none` 只隐藏动画图标，任务状态和 token 用量保留，`reset/default` 使用宿主默认 Braille/80ms。
未启用 working-indicator 时保留后台 Braille/120ms。两者不共用 loader，动画相位不要求同步。
RPC 仍显示静态标记并更新状态：初始化、等待模型、接收回答、工具调用、
等待权限批准、重试、子上下文压缩、探索压缩、取消；完成/失败/取消及退出时清理。
指示器追加累计用量 `task 12,345 tokens`，每次子模型完整响应后更新（包含缓存，不含自动压缩）。
探索压缩阶段单独显示 `compression 678 tokens`，按已返回摘要响应累计；首个响应前显示 pending，
不估算尚未结束的流式请求，不把统计写入消息正文。
`/ex-task-status` 也显示最新状态。

指示器与预览共用一个稳定挂载的 widget，避免更新时位置互换。全屏 TUI 点击指示器行展开/收起预览，
点击预览正文不切换；普通 TUI 不派发鼠标事件，使用 `/ex-task-watch`（或 `on`）打开、`/ex-task-watch off` 收起。
命令收起只隐藏预览，不移除运行中指示器、不取消任务。RPC 同样使用该命令，折叠依客户端展示。
展示阶段、耗时、累计用量、最近工具活动、assistant 文本及摘要诊断。工具调用参照 codemode：
`⋯/✓/✗ 工具名 截短参数 耗时`，每个调用更新同一行，成功不展示结果正文，失败附短错误。
按终端宽度截短并保留尾部耗时，不让长参数撑成多行；Assistant 按消息追加短预览，流式更新同一行，
空文本/纯工具调用不清除历史，与工具活动共用最近 12 条上限。每 250ms 最多刷新一次，
最多保留 12 条活动和短文本预览，长内容截断；不展示 thinking/图片/原始 provider 事件，不进入主模型上下文。
TUI 按主题高亮标签：执行/Assistant 用 accent，工具成功用 success，错误用 error，进度/摘要用 warning，
活动行跟随对应语义色，统计/路径/操作提示用 dim；展开预览正文使用主题 customMessageBg 背景和留白，指示器行保持原样。
RPC 保留纯文本标签，由客户端决定配色。
不抢占输入或权限弹窗，完整内容仍查看任务文档。完成/失败/取消后自动收起预览，仍可用命令重新打开最后一个任务的面板；
新任务会替换预览，reload/退出/会话替换清理。无任务时提示，RPC 通过 widget 事件展示，取决于客户端支持。

完整过程保存在 `~/.pi/agent/ex-tasks/<任务ID>/task.md`（遵循 `PI_CODING_AGENT_DIR`）：
包含完整结束消息（含思考及工具调用/结果）、诊断、原样最终答案、探索摘要和状态。
同目录 `events.jsonl` 保留子任务原始流式事件（包括取消前的部分输出），`evidence.txt` 仅保存排除思考和最终答案的中间探索证据。
摘要阶段另写 `summary-events.jsonl`，并同步追加到 task.md：逐次记录模型、pass/chunk、证据字符数、maxTokens、耗时、
stopReason/rawStopReason、错误、responseId、用量及响应文本/工具调用（包括未完成响应），不记录 thinking、凭证或原始请求载荷。
摘要失败仍累计已返回响应的用量；网络失败或取消前未返回的用量不可推测，统计只代表已报告部分。旧任务不会补写诊断。
子会话使用独立内存 SessionManager，不额外保存继承历史或创建主会话分支。
任务记录可能涉及敏感信息，目录/初始文件权限分别为 0700/0600。
可选 `outputDir` 自定义保存根目录，相对当前工作目录或绝对路径。

`/ex-task-status` 查看进度和文档路径；`/ex-task-cancel` 终止后台任务并保留记录。
同时仅运行一个后台任务；模型工具调用可排队，斜杠命令在已有任务或排队调用时拒绝新启动。切换会话、分叉会话、退出或 `/reload` 会取消后台任务并等待清理，
避免结果写入其他会话；不会撤销已产生的文件或外部系统变更，也不会自动恢复未完成任务。
任务执行失败时主会话只追加简短失败说明及记录路径，不追加完整过程；探索压缩失败不丢失最终答案。

子会话加载独立扩展实例、MCP/codemode/tool-search 及 skills；继承父会话有效设置和能从来源文件重新加载的
工具扩展。仅运行时临时注册、无法重新加载的工具不能自动复制，会明确报错。工具调用（含嵌套 MCP 调用）
限定在启动时父会话的工具范围内，子会话权限规则仍正常生效。父模型 runtime 的只读注册代理保留临时提供商和
运行时认证，不允许子扩展注销或覆盖父提供商；目前依赖 Pi 1.5 的私有 runtime 字段，失效时明确拒绝启动。

父会话使用 `pi-permission-system` 时，子会话也必须正常初始化权限保护，否则拒绝执行。
通过 `subagents:child:session-created/bound/disposed` 协议声明父子关系，`ask` 请求由权限扩展转发到主 UI，
批准/拒绝后继续。非权限类交互工具没有子 UI，可能不可用。
后台与主会话共享真实工作目录，避免同时修改同一文件；同进程取消无法强制杀死不响应取消的工具。
任务 assistant 用量与摘要用量记录在后台文件中，目前不计入主会话 footer 累计统计。
自动压缩事件记录在事件文件中，其用量不承诺被汇总到任务 assistant 用量。
斜杠命令的立即返回后台模式仅适合 TUI/RPC；一次性 print/JSON 退出会取消这种任务。模型工具等待完成，支持 print/JSON。当前只支持文字 instructions，不转发图片附件。

### 图片模型适配

从 `pi-image-model-adapter` 合并，提供两项能力：

- **图片输入适配**：当当前模型不支持图片输入时，用 `imageModel` 描述用户附件和工具返回的图片，
  在发送给模型的消息副本中替换为文字（包括 OCR）。原会话图片不变，切换到视觉模型后恢复原生图片输入。
  相同图片按哈希缓存，每个会话只描述一次，并发上限为 3；描述失败时替换为错误说明，不中断主请求。
- **图片生成**：配置 `imageGenerationModel` 后注册 `generate_image`，支持 `prompt`、
  `count`（1–4）、`path` 和 `referenceImagePaths`（最多 4 张参考图）。图片保存到磁盘并附加到工具结果，
  保存扩展名匹配实际图片格式；生成模型的用量计入会话统计。

```json
{
  "image-model-adapter": {
    "enable": true,
    "imageModel": "openai/gpt-5.2",
    "imageGenerationModel": "openrouter/black-forest-labs/flux.2-pro",
    "imageOutputDir": "generated-images"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `imageModel` | 可选，支持图片输入的聊天模型，格式 `provider/model-id` |
| `imageGenerationModel` | 可选，图片生成模型，格式 `provider/model-id` |
| `imageDescriptionPrompt` | 可选，覆盖默认图片描述提示词 |
| `imageOutputDir` | 可选，默认 `generated-images`，相对当前工作目录或绝对路径 |

两个模型字段可独立配置，不设置时不启用对应能力。已设置的字段必须为非空字符串。
`PI_IMAGE_MODEL`、`PI_IMAGE_GENERATION_MODEL`、`PI_IMAGE_OUTPUT_DIR` 环境变量优先于统一配置，
但不能绕过 `enable: true`。配置仍遵循本包的全局 → 受信任项目 → 项目配置目录合并规则。

生成模型先查询 pi-ai 内置图片目录（例如 OpenRouter），找不到时从常规模型注册表查询，
通过自定义 OpenAI 兼容端点的 `POST {baseUrl}/images/generations` 调用。
支持 base64 和 URL 响应、参考图、重试、取消，使用 pi 的提供商认证、请求头及 baseUrl 配置。
`/image-model-adapter` 查看有效配置、模型解析结果和本会话描述缓存数量。

描述过程在 TUI 中临时显示工作提示文字（`Describing images with …`），结束后恢复默认提示，
不设置状态栏信息；完成和错误仍通过英文通知展示。描述调用的用量不计入会话统计。
上下文压缩仍读取原始会话消息，不使用图片描述替换；重要图片信息建议在文字消息中说明。

**从旧扩展迁移：** 将旧 `pi-image-model-adapter.json` 或 `settings.json` 中的上述字段
移到 `pi-persional-ex.json` 的 `image-model-adapter` 对象，并设置 `enable: true`。
旧独立配置文件和 `settings.json` 适配器字段不再读取，环境变量仍保留。
卸载/停用旧扩展，避免重复图片转换、重复注册 `generate_image`；若其他扩展已提供同名工具，也应只保留一个实现。
原 `pi-image-model-adapter` 项目不会被本包修改。

## 目录结构与新增子功能

```text
extensions/pi-persional-ex/
├── index.ts           # 唯一扩展入口
├── config.ts          # 配置读取与校验
├── features.ts        # 子功能接口和注册表
└── features/
    ├── hello.ts       # 示例子功能
    ├── working-indicator.ts # 工作指示器
    ├── ex-task.ts           # 后台任务生命周期及摘要
    ├── ex-task/             # SDK 子会话、兼容桥接和任务记录序列化
    └── image-model-adapter/ # 图片描述、生成及 OpenAI 图片接口
tests/config.test.ts   # 配置和开关测试
```

1. 在 `features/` 下创建子模块，默认导出 `Feature` 对象：

```typescript
import type { Feature } from "../features.ts";

const feature: Feature = {
	name: "my-feature",
	register(pi, options, ctx) {
		// 仅启用时调用；options 包含此功能的配置。
		// 可以在这里注册工具、命令、后续事件。
		// 当前已经处于 session_start，请直接完成当前会话初始化。
		// 长生命周期资源须注册 session_shutdown 处理器释放。
	},
};

export default feature;
```

2. 在 `features.ts` 的 `features` 中增加懒加载定义：

```typescript
{ name: "my-feature", load: () => import("./features/my-feature.ts") },
```

3. 在示例配置中添加 `"my-feature": { "enable": false }`，补充测试和说明。

TypeScript + ESM，无构建步骤，pi 用 jiti 直接加载。使用 tab 缩进，类型使用
`import type`；宿主包仅放 `peerDependencies` / `devDependencies`。
UI 调用检查 `ctx.hasUI`，终端专属 API 检查 `ctx.mode === "tui"`。

## License

个人项目，未声明许可证。
