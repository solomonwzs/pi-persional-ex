# pi-persional-ex

一个 [pi coding agent](https://github.com/earendil-works/pi) 扩展，包含多个可独立开关的子功能。
**所有子功能默认关闭**，只在配置明确设置 `"enable": true` 时加载并注册。
目前包含 `hello` 示例、`working-indicator` 工作指示器和 `image-model-adapter` 图片适配子功能。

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
