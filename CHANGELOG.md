# Changelog

## [Unreleased]

- 合并 `pi-image-model-adapter` 为默认关闭的子功能，统一配置图片描述与生成模型，保留环境变量覆盖、参考图及自定义 OpenAI 图片接口。
- 工作指示器不再设置状态栏信息；hello 和工作指示器提示语统一使用英文。

- 新增默认关闭的 `working-indicator` 子功能，支持配置初始模式、动画间隔 `intervalMs`、自动跟随主题配色、命令切换及会话结束恢复默认。

- 改为单一扩展入口和懒加载子功能注册表，所有子功能默认关闭。
- 支持 `pi-persional-ex.json` 全局配置与受信任项目覆盖，使用 `enable` 控制开关。
- 将 hello 示例改为子功能，添加配置校验、开关及优先级测试。

## [0.1.0] - 2026-11-20

- 初始化 pi package 结构（`extensions/`、`package.json`、`tsconfig.json`）。
- 添加示例扩展 `extensions/hello.ts`：`hello` 工具、`/hello` 命令、`session_start` 通知。
