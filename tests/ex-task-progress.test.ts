import assert from "node:assert/strict";
import { test } from "node:test";
import workingIndicator from "../extensions/pi-persional-ex/features/working-indicator.ts";
import { publishIndicatorStyle } from "../extensions/pi-persional-ex/indicator-state.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createTaskIndicator, TASK_WIDGET } from "../extensions/pi-persional-ex/features/ex-task/progress.ts";

for (const mode of ["rpc", "tui"] as const) {
	test(`后台独立指示器状态、动画和清理: ${mode}`, async () => {
		const calls: { key: string; value?: string[] }[] = [];
		const ctx = { hasUI: true, mode, ui: {
			setWidget: (key: string, value?: string[]) => calls.push({ key, value }),
			theme: { fg: (_color: string, text: string) => text },
		} } as unknown as ExtensionCommandContext;
		const indicator = createTaskIndicator(ctx, "task-12345678");
		try {
			assert.match(calls.at(-1)!.value![0]!, /task pending tokens/);
			indicator.updateUsage(12345);
			assert.match(calls.at(-1)!.value![0]!, /task 12,345 tokens/);
			indicator.updateUsage(12345, 678);
			assert.match(calls.at(-1)!.value![0]!, /compression 678 tokens/);
			indicator.update("Tool call: bash");
			assert.match(calls.at(-1)!.value![0]!, /Tool call: bash/);
			const count = calls.length;
			await new Promise((resolve) => setTimeout(resolve, 150));
			assert.equal(calls.length > count, mode === "tui");
			assert.ok(calls.every((call) => call.key === TASK_WIDGET));
		} finally { indicator.stop(); }
		assert.equal(calls.at(-1)!.value, undefined);
		const count = calls.length; indicator.update("Late update"); indicator.updateUsage(99999, 999); indicator.stop();
		assert.equal(calls.length, count);
	});
}

test("后台指示器跟随 working-indicator 初始化、命令切换、间隔和 shutdown，实例隔离", async () => {
	const calls: (string[] | undefined)[] = [];
	let command: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
	const handlers = new Map<string, (event: unknown, ctx: ExtensionCommandContext) => void>();
	const pi = { on: (name: string, handler: (event: unknown, ctx: ExtensionCommandContext) => void) => handlers.set(name, handler),
		registerCommand: (_name: string, definition: { handler: typeof command }) => { command = definition.handler; },
	} as unknown as ExtensionAPI;
	const ctx = { hasUI: true, mode: "tui", ui: { setWidget: (_key: string, value?: string[]) => calls.push(value),
		setWorkingIndicator: () => {}, notify: () => {}, theme: { fg: (_color: string, text: string) => text },
	} } as unknown as ExtensionCommandContext;
	const indicator = createTaskIndicator(ctx, "test", pi);
	try {
		workingIndicator.register(pi, { mode: "dot", intervalMs: 10 }, ctx);
		assert.match(calls.at(-1)![0]!, /^● Background task/);
		let count = calls.length;
		await new Promise((resolve) => setTimeout(resolve, 35));
		assert.equal(calls.length, count); // single frame: no timer
		await command!("pulse", ctx);
		assert.match(calls.at(-1)![0]!, /^· Background task/);
		count = calls.length;
		await new Promise((resolve) => setTimeout(resolve, 35));
		assert.ok(calls.length >= count + 2); // configured 10ms, not 120ms
		await command!("none", ctx);
		assert.match(calls.at(-1)![0]!, /^Background task/);
		count = calls.length;
		await new Promise((resolve) => setTimeout(resolve, 35));
		assert.equal(calls.length, count);
		publishIndicatorStyle({} as ExtensionAPI, { frames: ["OTHER"] });
		assert.equal(calls.length, count);
		await command!("reset", ctx);
		assert.match(calls.at(-1)![0]!, /^⠋ Background task/);
		handlers.get("session_shutdown")!({}, ctx);
		assert.match(calls.at(-1)![0]!, /^⠋ Background task/);
	} finally { indicator.stop(); }
	const count = calls.length;
	publishIndicatorStyle(pi, { frames: ["LATE"] });
	assert.equal(calls.length, count);
});

test("无 UI 不设置后台指示器", () => {
	const ctx = { hasUI: false, mode: "print", ui: { setWidget: () => assert.fail("No UI") } } as unknown as ExtensionCommandContext;
	const indicator = createTaskIndicator(ctx, "task"); indicator.update("Running"); indicator.stop();
});
