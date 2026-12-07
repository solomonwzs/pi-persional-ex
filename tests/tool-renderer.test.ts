import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ToolRendererResolver, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { installToolRenderer, registerDeferredToolRenderer } from "../extensions/pi-persional-ex/tool-renderer.ts";

function fixture() {
	let resolver: ToolRendererResolver | undefined;
	const pi = { registerToolRenderer(value: ToolRendererResolver) { resolver = value; } } as ExtensionAPI;
	return { pi, resolve: (name = "ex_task") => resolver!(name, () => undefined) };
}

test("历史工具组件创建后绑定 renderer，调用/结果和鼠标动态恢复，reload 实例隔离", () => {
	const f = fixture(); registerDeferredToolRenderer(f.pi, "ex_task");
	const renderers = f.resolve()!;
	assert.equal(f.resolve("read"), undefined);
	const args = { instructions: "Task" };
	const theme = { fg: (_color: string, value: string) => value } as Parameters<NonNullable<ToolRenderers["renderCall"]>>[1];
	const context = { outputPad: 0 } as Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
	const call = renderers.renderCall!(args, theme, context)!;
	const result = renderers.renderResult!({ content: [{ type: "text", text: "Raw answer" }], details: {} }, { expanded: false, isPartial: false }, theme, context)!;
	assert.match(call.render(100).join("\n"), /ex_task/);
	assert.match(result.render(100).join("\n"), /Raw answer/);
	let clicked = false;
	installToolRenderer(f.pi, "ex_task", { renderCall: () => new Text("Styled call"), renderResult: () => ({ render: () => ["Styled result"], invalidate() {}, handleMouse() { clicked = true; return { handled: true }; } }) });
	assert.match(call.render(100).join("\n"), /Styled call/);
	assert.match(result.render(100).join("\n"), /Styled result/);
	result.handleMouse?.({} as Parameters<NonNullable<typeof result.handleMouse>>[0]);
	assert.equal(clicked, true);
	const other = fixture(); registerDeferredToolRenderer(other.pi, "ex_task");
	assert.match(other.resolve()!.renderCall!(args, theme, context)!.render(100).join("\n"), /ex_task/);
});
