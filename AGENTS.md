# AGENTS.md

本仓库是 pi coding agent 的单一扩展（pi package），包含多个可配置子功能。

## 结构

- `extensions/pi-persional-ex/index.ts` — 唯一扩展入口，清单只声明此文件。
- `extensions/pi-persional-ex/config.ts` — 配置读取与严格校验。
- `extensions/pi-persional-ex/features.ts` — 子功能接口及懒加载注册表。
- `extensions/pi-persional-ex/features/*.ts` — 子功能实现，默认导出 `Feature` 对象。
- `pi-persional-ex.example.json` — 配置示例，不作为实际配置自动加载。
- `tests/*.test.ts` — 测试。

## 约定

- 所有子功能默认关闭，只有配置 `enable === true` 才导入并注册。
- 新增子功能必须加入注册表、示例配置、README 和测试，不要新增独立扩展入口绕过配置。
- 配置按全局 → 受信任项目根目录 → 项目配置目录合并；修改后 `/reload`。
- TypeScript + ESM，无构建步骤（pi 用 jiti 直接加载 `.ts`）。
- 使用 tab 缩进；仅类型的导入用 `import type`。
- 工具参数 schema 用 `typebox` 的 `Type`，同时导出 `Static<typeof schema>` 类型。
- 有副作用的工具优先用 `defineTool()`，便于复用类型与渲染。
- 需要 UI 时先判断 `ctx.hasUI`；终端专属 API 判断 `ctx.mode === "tui"`。
- 子功能 `register` 在 `session_start` 调用，直接初始化当前会话，不再订阅当前 session_start。
- 长生命周期资源在 `session_shutdown` 释放。
- 宿主包（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、
  `@earendil-works/pi-agent-core`、`@earendil-works/pi-tui`、`typebox`）
  只放 `peerDependencies` 或 `devDependencies`，禁止放 `dependencies`。

## 验证

- 类型检查：`npm run typecheck`
- 测试：`npm test`（Node.js 22.6+，使用原生 TS 类型擦除）
- 冒烟加载：`pi -e ./extensions/pi-persional-ex/index.ts --help`
- 交互测试：`pi -e ./extensions/pi-persional-ex/index.ts`

## 参考

- `docs/extensions.md` — 事件、API、自定义 UI
- `docs/packages.md` — 打包与分发
- `examples/extensions/` — 官方示例
（以上均位于 pi 安装目录：`$(npm root -g)/@earendil-works/pi-coding-agent/`）
