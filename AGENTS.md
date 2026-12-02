# AGENTS.md

本仓库是 pi coding agent 的个人扩展集合（pi package）。

## 结构

- `extensions/*.ts` — 扩展入口，每个文件默认导出一个 `(pi: ExtensionAPI) => void` 工厂。
- `extensions/<name>/index.ts` — 多文件扩展的入口。
- `package.json` 的 `pi.extensions` 声明入口；新增顶层扩展文件会被 glob 自动包含。

## 约定

- TypeScript + ESM，无构建步骤（pi 用 jiti 直接加载 `.ts`）。
- 使用 tab 缩进；仅类型的导入用 `import type`。
- 工具参数 schema 用 `typebox` 的 `Type`，同时导出 `Static<typeof schema>` 类型。
- 有副作用的工具优先用 `defineTool()`，便于复用类型与渲染。
- 需要 UI 时先判断 `ctx.hasUI`；终端专属 API 判断 `ctx.mode === "tui"`。
- 长生命周期资源在 `session_start` 创建，在 `session_shutdown` 释放。
- 宿主包（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、
  `@earendil-works/pi-agent-core`、`@earendil-works/pi-tui`、`typebox`）
  只放 `peerDependencies` 或 `devDependencies`，禁止放 `dependencies`。

## 验证

- 类型检查：`npm run typecheck`
- 冒烟加载：`pi -e ./extensions/<name>.ts --help`
- 交互测试：`pi -e ./extensions/<name>.ts`

## 参考

- `docs/extensions.md` — 事件、API、自定义 UI
- `docs/packages.md` — 打包与分发
- `examples/extensions/` — 官方示例
（以上均位于 pi 安装目录：`$(npm root -g)/@earendil-works/pi-coding-agent/`）
