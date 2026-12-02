# pi-persional-ex

一个 [pi coding agent](https://github.com/earendil-works/pi) 扩展，包含多个可独立开关的子功能。
**所有子功能默认关闭**，只在配置明确设置 `"enable": true` 时加载并注册。
目前包含 `hello` 示例子功能；后续子功能统一添加到注册表。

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

关闭时不会导入子模块，也不会注册其工具、命令或事件。

## 目录结构与新增子功能

```text
extensions/pi-persional-ex/
├── index.ts           # 唯一扩展入口
├── config.ts          # 配置读取与校验
├── features.ts        # 子功能接口和注册表
└── features/
    └── hello.ts       # 子功能实现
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
