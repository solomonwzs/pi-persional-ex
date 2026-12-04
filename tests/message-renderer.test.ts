import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, MessageRenderer, MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { installMessageRenderer, registerDeferredRenderer } from "../extensions/pi-persional-ex/message-renderer.ts";
import { renderTaskResult, resultContent } from "../extensions/pi-persional-ex/features/ex-task/result-renderer.ts";

initTheme();
const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text } as unknown as Theme;
const options: MessageRenderOptions = { expanded: false, outputPad: 1, keyText: () => "", keyHint: (_id, text) => text };
function harness() {
	let registered: MessageRenderer | undefined;
	let calls = 0;
	const pi = { registerMessageRenderer: (_type: string, renderer: MessageRenderer) => { registered = renderer; calls++; } } as unknown as ExtensionAPI;
	return { pi, renderer: () => registered!, calls: () => calls };
}
const details = { id: "reload", documentPath: "/tmp/task.md", finalText: "Full final answer", explorationSummary: "Exploration only" };
const message = { customType: "ex-task-result", role: "custom" as const, content: resultContent(details), details, display: true, timestamp: 1 };

test("reload 历史组件先创建，session_start 后安装 renderer，原组件恢复折叠和鼠标交互", () => {
	const h = harness();
	registerDeferredRenderer(h.pi, "ex-task-result");
	// Same callback is captured by historical messages before feature registration.
	const component = h.renderer()(message, options, theme)!;
	assert.match(component.render(120).join("\n"), /Exploration only/);
	installMessageRenderer(h.pi, "ex-task-result", renderTaskResult);
	assert.equal(h.calls(), 1);
	const collapsed = component.render(120).join("\n");
	assert.match(collapsed, /Background task details/);
	assert.match(collapsed, /Full final answer/);
	assert.doesNotMatch(collapsed, /Exploration only/);
	const result = component.handleMouse?.({ type: "click", button: "left", x: 2, y: 1, screenX: 2, screenY: 1,
		width: 120, height: 20, shift: false, alt: false, ctrl: false });
	assert.equal(result?.handled, true);
	assert.match(component.render(120).join("\n"), /Exploration only/);
	component.invalidate();
	assert.match(component.render(120).join("\n"), /Exploration only/);
});

test("未启用功能保持普通渲染，新 reload 实例不继承旧绑定", () => {
	const old = harness();
	registerDeferredRenderer(old.pi, "ex-task-result");
	installMessageRenderer(old.pi, "ex-task-result", renderTaskResult);
	const fresh = harness();
	registerDeferredRenderer(fresh.pi, "ex-task-result");
	const output = fresh.renderer()(message, options, theme)!.render(120).join("\n");
	assert.match(output, /Exploration only/);
	assert.doesNotMatch(output, /Background task details/);
});

test("无代理的独立 feature 注册仍直接注册 renderer", () => {
	const h = harness();
	installMessageRenderer(h.pi, "ex-task-result", renderTaskResult);
	assert.equal(h.renderer(), renderTaskResult);
});
