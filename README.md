# pi-persional-ex

个人使用的 [pi coding agent](https://github.com/earendil-works/pi) 扩展集合。

扩展是运行在 pi 进程内的 TypeScript 模块，可以注册工具、斜杠命令、快捷键，
监听生命周期事件，或提供 custom provider / MCP server。本仓库按 pi 的
package 约定组织（见 pi 安装目录下的 `docs/packages.md`），可以从本地路径、
npm 或 git 安装。

## 目录结构

```text
pi-persional-ex/
├── extensions/          # 扩展入口，package.json 的 pi.extensions 指向此目录
│   └── hello.ts         # 示例扩展（工具 + 命令 + 事件）
├── package.json         # pi package 清单与开发依赖
├── tsconfig.json        # 仅用于类型检查（pi 通过 jiti 直接运行 TS）
├── AGENTS.md            # 给 AI agent 的项目约定
└── README.md
```

新增扩展：在 `extensions/` 下新建 `my-thing.ts`，默认导出一个接收
`ExtensionAPI` 的工厂函数即可。支持多文件扩展：

```text
extensions/my-thing/
├── index.ts        # export default function (pi: ExtensionAPI) {}
├── tools.ts
└── util.ts
```

## 快速开始

```bash
npm install          # 安装类型检查所需的 devDependencies
npm run typecheck    # tsc --noEmit
```

不安装到 settings，单次加载测试：

```bash
pi -e ./extensions/hello.ts
```

安装为本项目的 package（写入 `~/.pi/agent/settings.json`）：

```bash
pi install "$(pwd)"          # 或 pi install ./ 的相对/绝对路径
pi list                      # 确认已加载
```

也可以只把某个扩展软链进全局扩展目录，`/reload` 后热更新：

```bash
ln -s "$(pwd)/extensions/hello.ts" ~/.pi/agent/extensions/hello.ts
```

## 示例扩展能做什么

`extensions/hello.ts` 演示了三种最常见的注册方式：

| 能力 | API | 效果 |
| --- | --- | --- |
| 自定义工具 | `pi.registerTool()` | 模型可调用 `hello` 工具 |
| 斜杠命令 | `pi.registerCommand("hello")` | 用户输入 `/hello 名字` |
| 生命周期事件 | `pi.on("session_start")` | 会话开始/切换/重载时提示 |

其他常用入口：

- `pi.on("tool_call")` — 拦截或改写工具调用（权限门禁、危险命令确认）
- `pi.on("tool_result")` — 修改工具结果
- `pi.on("before_agent_start")` — 注入上下文、追加 system prompt
- `pi.on("context")` — 在请求前裁剪/改写消息
- `pi.registerShortcut()` / `pi.registerFlag()` — 快捷键与命令行参数
- `pi.registerProvider()` — 自定义模型 provider

完整事件与 API 见 pi 安装目录下的 `docs/extensions.md` 与 `examples/extensions/`。

## 开发约定

- 纯 ESM，使用 tab 缩进，导入类型时用 `import type`（`verbatimModuleSyntax`）。
- 宿主提供的包（`@earendil-works/*`、`typebox`）放在 `peerDependencies`，
  不要放进 `dependencies`，也不要打包进产物。
- 其他运行时依赖放 `dependencies`，并确保随包发布。
- 不要在工厂函数里启动后台进程/定时器；延迟到 `session_start`，并在
  `session_shutdown` 中清理。
- 面向用户的 UI 调用前检查 `ctx.hasUI`，终端专属功能检查 `ctx.mode === "tui"`。

## License

个人项目，未声明许可证。
