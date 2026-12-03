/** hello 子功能：只有统一入口确认启用后才注册。 */

import { defineTool } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import { Type } from "typebox";
import type { Feature } from "../features.ts";

/** 工具参数 schema；导出类型供其他扩展在 tool_call 事件里复用。 */
export const helloSchema = Type.Object({
	name: Type.String({ description: "Name to greet" }),
	enthusiasm: Type.Optional(
		Type.Integer({ description: "Number of exclamation marks (1–5, default: 1)", minimum: 1, maximum: 5 }),
	),
});

export type HelloInput = Static<typeof helloSchema>;

const helloTool = defineTool({
	name: "hello",
	label: "Hello",
	description: "Greet someone by name to verify that the extension is loaded correctly",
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

const hello: Feature = {
	name: "hello",
	register(pi, _options, ctx) {
		pi.registerTool(helloTool);

		// 斜杠命令：/hello [name]
		pi.registerCommand("hello", {
			description: "Greet someone by name (example command)",
			handler: async (args, ctx) => {
				if (!ctx.hasUI) return;
				const name = args.trim() || "world";
				ctx.ui.notify(`Hello, ${name}!`, "info");
			},
		});

		if (ctx.hasUI) ctx.ui.notify("pi-persional-ex: hello enabled", "info");
	},
};

export default hello;
