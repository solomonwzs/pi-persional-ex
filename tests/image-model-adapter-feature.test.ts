import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerEnabledFeatures } from "../extensions/pi-persional-ex/features.ts";

function harness() {
	const tools: string[] = [];
	let command: ((args: string, ctx: ExtensionCommandContext) => Promise<void> | void) | undefined;
	const handlers = new Map<string, (event: never, ctx: ExtensionContext) => unknown>();
	const notices: string[] = [];
	const statuses: unknown[] = [];
	const pi = {
		registerTool(tool: { name: string }) { tools.push(tool.name); },
		registerCommand(name: string, value: { handler: typeof command }) {
			assert.equal(name, "image-model-adapter");
			command = value.handler;
		},
		on(name: string, handler: (event: never, ctx: ExtensionContext) => unknown) { handlers.set(name, handler); },
	} as unknown as ExtensionAPI;
	const ctx = {
		hasUI: true, mode: "rpc", cwd: process.cwd(),
		modelRegistry: { find: () => undefined },
		ui: {
			notify: (text: string) => notices.push(text),
			setStatus: (...args: unknown[]) => statuses.push(args),
			setWorkingMessage: () => { throw new Error("Terminal API must not be called in RPC mode"); },
		},
	} as unknown as ExtensionCommandContext;
	return { pi, ctx, tools, handlers, notices, statuses,
		async inspect() { assert.ok(command); await command("", ctx); },
	};
}

test("图片适配默认关闭，即使环境变量配置了生成模型也不注册", async () => {
	const previous = process.env.PI_IMAGE_GENERATION_MODEL;
	process.env.PI_IMAGE_GENERATION_MODEL = "custom/image";
	try {
		const h = harness();
		await registerEnabledFeatures(h.pi, h.ctx, {});
		await registerEnabledFeatures(h.pi, h.ctx, { "image-model-adapter": { enable: false } });
		assert.deepEqual(h.tools, []);
		assert.equal(h.handlers.size, 0);
	} finally {
		if (previous === undefined) delete process.env.PI_IMAGE_GENERATION_MODEL;
		else process.env.PI_IMAGE_GENERATION_MODEL = previous;
	}
});

test("启用后直接初始化、注册工具和命令，并在关闭时清理", async () => {
	const { default: feature } = await import("../extensions/pi-persional-ex/features/image-model-adapter/index.ts");
	const h = harness();
	await feature.register(h.pi, { imageGenerationModel: "custom/image" }, h.ctx);
	assert.deepEqual(h.tools, ["generate_image"]);
	assert.equal(h.handlers.has("session_start"), false);
	assert.ok(h.handlers.has("context"));
	await h.inspect();
	assert.match(h.notices.at(-1)!, /images described this session: 0/);
	const shutdown = h.handlers.get("session_shutdown");
	assert.ok(shutdown);
	await shutdown({} as never, h.ctx);
	assert.deepEqual(h.statuses, []);
});
