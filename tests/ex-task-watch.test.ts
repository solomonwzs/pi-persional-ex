import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTaskIndicator, TASK_WIDGET } from "../extensions/pi-persional-ex/features/ex-task/progress.ts";
import { createTaskWatch, WATCH_WIDGET } from "../extensions/pi-persional-ex/features/ex-task/watch.ts";

test("只读面板限量、限频、过滤 thinking 和控制字符，关闭重开及退出清理", async () => {
	const calls: (string[] | undefined)[] = [];
	const ctx = { hasUI: true, mode: "rpc", ui: { setWidget: (key: string, value?: string[]) => {
		assert.equal(key, WATCH_WIDGET); calls.push(value);
	} } } as unknown as ExtensionContext;
	const watch = createTaskWatch();
	try {
		assert.equal(watch.show(ctx), false);
		watch.start("task-123456", "/tmp/task.md");
		watch.show(ctx);
		const count = calls.length;
		for (let i = 0; i < 30; i++) watch.event({ type: "tool_execution_start", toolCallId: String(i), toolName: "read", args: { path: `file-${i}` } });
		watch.event({ type: "message_update", message: { role: "assistant", content: [{ type: "thinking", thinking: "SECRET" }, { type: "text", text: "Output\x1b[31m" }] } } as Parameters<typeof watch.event>[0]);
		watch.usage(1234, 567);
		assert.equal(calls.length, count);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const text = calls.at(-1)!.join("\n");
		assert.match(text, /file-29/); assert.doesNotMatch(text, /file-0"|SECRET|\x1b/);
		assert.match(text, /1,234 tokens.*567 tokens/);
		assert.ok(calls.at(-1)!.length <= 17);
		watch.finish("Completed");
		assert.equal(calls.at(-1), undefined); // completion automatically closes preview
		watch.hide(); assert.equal(calls.at(-1), undefined);
		watch.show(ctx); assert.match(calls.at(-1)!.join("\n"), /Completed/);
		watch.start("second", "/tmp/second.md");
		watch.hide(); watch.show(ctx);
		assert.doesNotMatch(calls.at(-1)!.join("\n"), /file-29|Output/);
	} finally { watch.dispose(); }
	const count = calls.length;
	await new Promise((resolve) => setTimeout(resolve, 300));
	watch.note("late"); watch.event({ type: "tool_execution_start", toolCallId: "late", toolName: "read", args: {} });
	assert.equal(watch.show(ctx), false); assert.equal(calls.length, count);
});

test("合并 widget 稳定挂载，点击标题展开收起，正文不切换，关闭不停止指示器", () => {
	let component: Component | undefined;
	let mounts = 0;
	const colors: string[] = [];
	const backgrounds: string[] = [];
	const keys: string[] = [];
	const ctx = { hasUI: true, mode: "tui", ui: { theme: { fg: (_color: string, text: string) => text },
		setWidget: (key: string, value: unknown) => {
			keys.push(key);
			if (typeof value === "function") { mounts++; component = value({ requestRender() {} }, { fg: (color: string, text: string) => { colors.push(color); return text; },
				bg: (color: string, text: string) => { backgrounds.push(color); return text; } }); }
		},
	} } as unknown as ExtensionContext;
	const watch = createTaskWatch(); watch.start("test", "/tmp/record.md");
	const indicator = createTaskIndicator(ctx, "test", undefined, watch);
	const click = (overrides: Partial<TuiMouseEvent> = {}) => {
		component!.render(120);
		return component!.handleMouse?.({ type: "click", button: "left", x: 0, y: 0, screenX: 0, screenY: 0, width: 120, height: 40,
			ctrl: false, alt: false, shift: false, ...overrides });
	};
	try {
		assert.doesNotMatch(component!.render(120).join("\n"), /Record:/);
		assert.equal(click()?.handled, true);
		assert.match(component!.render(120).join("\n"), /Record:/);
		assert.ok(backgrounds.includes("customMessageBg"));
		watch.event({ type: "tool_execution_start", toolCallId: "ok", toolName: "read", args: { path: "README.md" } });
		watch.event({ type: "tool_execution_update", toolCallId: "ok", toolName: "read", args: {}, partialResult: { content: [{ type: "text", text: "Verbose progress" }] } });
		watch.event({ type: "tool_execution_end", toolCallId: "ok", toolName: "read", result: { content: [{ type: "text", text: "Read successfully" }] }, isError: false });
		watch.event({ type: "tool_execution_end", toolCallId: "error", toolName: "bash", result: { content: [{ type: "text", text: "Failed command" }] }, isError: true });
		watch.note("Compressing");
		const expanded = component!.render(120).join("\n");
		assert.match(expanded, /✓ read .*ms/);
		assert.doesNotMatch(expanded, /Read successfully|Verbose progress/);
		assert.equal(expanded.split("\n").filter((line) => line.includes("✓ read")).length, 1);
		assert.match(expanded, /README.md/);
		assert.match(expanded, /✗ bash .*Failed command.*ms/);
		assert.match(expanded, /Summary: Compressing/);
		for (const color of ["accent", "success", "error", "warning", "dim"]) assert.ok(colors.includes(color), color);
		const recordLine = component!.render(120).findIndex((line) => line.includes("Record:"));
		assert.equal(click({ y: recordLine }), undefined);
		assert.equal(click({ button: "right" }), undefined);
		assert.equal(click({ shift: true }), undefined);
		indicator.update("Running"); indicator.updateUsage(123);
		assert.equal(mounts, 1);
		assert.equal(click()?.handled, true);
		assert.doesNotMatch(component!.render(120).join("\n"), /Record:/);
		watch.show(ctx); watch.hide();
		assert.match(component!.render(120).join("\n"), /Running.*123 tokens/);
		assert.equal(mounts, 1);
		assert.ok(keys.every((key) => key === TASK_WIDGET));
	} finally { indicator.stop(); watch.dispose(); }
});

test("Assistant 按消息追加，流式更新原行，空消息不清除历史", () => {
	let lines: string[] = [];
	const ctx = { hasUI: true, mode: "rpc", ui: { setWidget: (_key: string, value?: string[]) => { lines = value ?? []; } } } as unknown as ExtensionContext;
	const watch = createTaskWatch(); watch.start("id", "path");
	const emit = (type: "message_start" | "message_update" | "message_end", text: string) => watch.event({ type,
		message: { role: "assistant", content: text ? [{ type: "text", text }] : [] },
	} as Parameters<typeof watch.event>[0]);
	try {
		emit("message_start", ""); emit("message_update", "First"); emit("message_update", "First complete"); emit("message_end", "First complete");
		emit("message_start", ""); emit("message_end", "");
		emit("message_start", ""); emit("message_update", "Second"); emit("message_end", "Second complete");
		watch.show(ctx);
		assert.deepEqual(lines.filter((line) => line.startsWith("Assistant:")), ["Assistant: First complete", "Assistant: Second complete"]);
	} finally { watch.dispose(); }
});

test("无 UI 不创建观察面板", () => {
	const watch = createTaskWatch(); watch.start("id", "path");
	assert.equal(watch.show({ hasUI: false } as ExtensionContext), false);
	watch.dispose();
});
