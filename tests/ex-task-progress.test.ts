import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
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

test("无 UI 不设置后台指示器", () => {
	const ctx = { hasUI: false, mode: "print", ui: { setWidget: () => assert.fail("No UI") } } as unknown as ExtensionCommandContext;
	const indicator = createTaskIndicator(ctx, "task"); indicator.update("Running"); indicator.stop();
});
