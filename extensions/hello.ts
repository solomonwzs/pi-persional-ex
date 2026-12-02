/**
 * hello — 最小可用的 pi 扩展示例。
 *
 * 一个扩展就是一个导出了默认工厂函数的 TypeScript 模块，工厂接收
 * `ExtensionAPI`，可在其中注册工具、命令、快捷键，或订阅生命周期事件。
 *
 * 复制这个文件作为新扩展的起点，然后用 `pi -e ./extensions/hello.ts`
 * 单独加载测试。
 */

import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

/** 工具参数 schema；导出类型供其他扩展在 tool_call 事件里复用。 */
export const helloSchema = Type.Object({
	name: Type.String({ description: "要问候的名字" }),
	enthusiasm: Type.Optional(
		Type.Integer({ description: "感叹号数量（1-5，默认 1）", minimum: 1, maximum: 5 }),
	),
});

export type HelloInput = Static<typeof helloSchema>;

const helloTool = defineTool({
	name: "hello",
	label: "Hello",
	description: "向指定名字问好，用于验证扩展是否正确加载",
	parameters: helloSchema,

	async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
		const marks = "!".repeat(params.enthusiasm ?? 1);
		const text = `Hello, ${params.name}${marks}`;

		return {
			// content 会作为工具结果显示给模型
			content: [{ type: "text", text }],
			// details 只用于 TUI 渲染，不发送给模型
			details: { greeted: params.name, marks: params.enthusiasm ?? 1 },
		};
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(helloTool);

	// 斜杠命令：/hello [name]
	pi.registerCommand("hello", {
		description: "向指定名字问好（示例命令）",
		handler: async (args, ctx) => {
			const name = args.trim() || "world";
			ctx.ui.notify(`Hello, ${name}!`, "info");
		},
	});

	// 生命周期事件：会话开始（含 /new、/resume、/reload）
	pi.on("session_start", async (event, ctx) => {
		if (!ctx.hasUI) return;
		ctx.ui.notify(`pi-persional-ex 已加载（${event.reason}）`, "info");
	});
}
