import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent } from "@earendil-works/pi-tui";
import { renderTaskResult, resultContent, taskStats } from "../extensions/pi-persional-ex/features/ex-task/result-renderer.ts";

initTheme();
const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text } as unknown as Theme;
const details = { taskTokens: 123456, compressedTokens: 987, compressionTokens: 1234, durationMs: 125000, id: "task", documentPath: "/tmp/task-secret.md", finalText: "Complete final answer with all details.\n", explorationSummary: "Intermediate discovery only." };
const message = { customType: "ex-task-result", role: "custom" as const, content: resultContent(details), details, display: true, timestamp: 1 };
const options = (expanded: boolean): MessageRenderOptions => ({ expanded, outputPad: 1, keyText: () => "Ctrl+O", keyHint: (_id, label) => `Ctrl+O ${label}` });

function click(component: Component, overrides: Partial<TuiMouseEvent> = {}) {
	component.render(120);
	return component.handleMouse?.({ type: "click", button: "left", x: 2, y: 1, screenX: 2, screenY: 1,
		width: 120, height: 20, shift: false, alt: false, ctrl: false, ...overrides });
}

test("结果默认折叠，点击仅展开本消息，完整答案一直在最后", () => {
	const component = renderTaskResult(message, options(false), theme)!;
	const collapsed = component.render(120).join("\n");
	assert.match(collapsed, /▶ Background task details/);
	assert.match(collapsed, /click to expand/);
	assert.match(collapsed, /task 123,456 tokens/);
	assert.match(collapsed, /compressed ~987 tokens/);
	assert.match(collapsed, /2m 5s/);
	assert.doesNotMatch(collapsed, /Ctrl\+O/);
	assert.doesNotMatch(collapsed, /Intermediate discovery|task-secret/);
	assert.match(collapsed, /Complete final answer with all details/);
	// The host's global expansion must not expand this block.
	assert.doesNotMatch(renderTaskResult(message, options(true), theme)!.render(120).join("\n"), /Intermediate discovery/);
	assert.equal(click(component)?.handled, true);
	const expanded = component.render(120).join("\n");
	assert.match(expanded, /▼ Background task details/);
	assert.match(expanded, /Intermediate discovery only/);
	assert.match(expanded, /task-secret/);
	assert.match(expanded, /Exploration compression usage:.*1,234/);
	assert.ok(expanded.indexOf("task-secret") < expanded.indexOf("Complete final answer"));
	assert.ok(message.content.endsWith(details.finalText));
	// Rebuilds preserve the independent clicked state despite global collapse.
	assert.match(renderTaskResult(message, options(false), theme)!.render(120).join("\n"), /Intermediate discovery/);
	const other = renderTaskResult({ ...message, details: { ...details } }, options(true), theme)!;
	assert.doesNotMatch(other.render(120).join("\n"), /Intermediate discovery/);
	assert.equal(click(component, { button: "right" }), undefined);
	assert.equal(click(component, { type: "drag" }), undefined);
	assert.equal(click(component, { shift: true }), undefined);
	const bodyLine = component.render(120).findIndex((line) => line.includes("Intermediate discovery"));
	assert.ok(bodyLine > 1);
	// Clicking the final answer never toggles the metadata block.
	const answerLine = component.render(120).findIndex((line) => line.includes("Complete final answer"));
	assert.equal(click(component, { y: answerLine }), undefined);
	// Expanded body, not just the title, can collapse the block.
	assert.equal(click(component, { y: bodyLine })?.handled, true);
	assert.doesNotMatch(component.render(120).join("\n"), /Intermediate discovery/);
	// Padding also belongs to the clickable block.
	assert.equal(click(component, { x: 0, y: 0 })?.handled, true);
	assert.match(component.render(120).join("\n"), /Intermediate discovery/);
	assert.equal(click(component, { x: 119, y: 0 })?.handled, true);
	assert.doesNotMatch(component.render(120).join("\n"), /Intermediate discovery/);
	assert.match(component.render(120).join("\n"), /Complete final answer/);
});

test("摘要失败提示及路径也折叠，最终答案保留", () => {
	const failedDetails = { ...details, explorationSummary: "", compressionError: "Model unavailable" };
	const result = { ...message, details: failedDetails, content: resultContent(failedDetails) };
	assert.ok(result.content.endsWith(details.finalText));
	assert.match(result.content, /compression was unavailable/);
	const collapsed = renderTaskResult(result, options(false), theme)!.render(120).join("\n");
	assert.doesNotMatch(collapsed, /compression was unavailable|task-secret/);
	assert.match(collapsed, /Complete final answer/);
});

test("统计只由 renderer 展示，不进入消息正文", () => {
	const content = resultContent(details);
	assert.match(content, /Intermediate discovery only/);
	assert.match(content, /Full task record/);
	assert.ok(content.endsWith(details.finalText));
	assert.doesNotMatch(content, /Task usage:|Exploration compression usage:|Returned content:|Elapsed:|123,456|987|1,234/);
	assert.equal(resultContent({ ...details, taskTokens: 999, compressedTokens: 333, compressionTokens: 666, durationMs: 123 }), content);
});

test("UI 统计使用与标题相同的 dim 样式，摘要仍独立渲染", () => {
	const colors: Array<{ color: string; text: string }> = [];
	const styledTheme = { ...theme, fg: (color: string, text: string) => {
		colors.push({ color, text });
		return text;
	} } as unknown as Theme;
	const component = renderTaskResult({ ...message }, options(false), styledTheme)!;
	click(component);
	const header = colors.find((item) => item.text.includes("Background task details"));
	const stats = colors.find((item) => item.text.startsWith("Task usage:"));
	assert.equal(header?.color, "dim");
	assert.equal(stats?.color, header?.color);
	assert.match(stats!.text, /Exploration compression usage:/);
	assert.doesNotMatch(stats!.text, /Intermediate discovery|Full task record/);
});

test("任务统计的时长格式和旧记录兼容", () => {
	assert.match(taskStats({ ...details, durationMs: 3723000 }), /1h 2m 3s/);
	assert.match(taskStats({ ...details, durationMs: 1500 }), /2s/);
	assert.match(taskStats({ id: "old", documentPath: "/tmp/old", finalText: "Done" }), /task n\/a tokens/);
});

test("旧结果和执行失败使用宿主原始渲染", () => {
	assert.equal(renderTaskResult({ ...message, details: undefined }, options(false), theme), undefined);
	assert.equal(renderTaskResult({ ...message, details: { failed: true } }, options(false), theme), undefined);
});
