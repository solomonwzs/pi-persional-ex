import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createExTaskFeature, summarizeTask, exTaskSchema } from "../extensions/pi-persional-ex/features/ex-task.ts";
import type { Usage } from "@earendil-works/pi-ai";
import type { WorkerOptions } from "../extensions/pi-persional-ex/features/ex-task/worker.ts";
import { inChildTask } from "../extensions/pi-persional-ex/features/ex-task/child-context.ts";
import { buildTaskTranscript } from "../extensions/pi-persional-ex/features/ex-task/transcript.ts";
import { registerEnabledFeatures } from "../extensions/pi-persional-ex/features.ts";

function harness() {
	const tools = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>();
	const commands = new Map<string, (args: string, ctx: ExtensionCommandContext) => Promise<void>>();
	const handlers = new Map<string, () => Promise<void>>();
	const messages: { customType: string; content: string; details?: unknown }[] = [];
	const notices: string[] = [];
	const requests: string[] = [];
	const deliveries: unknown[] = [];
	const widgets: unknown[] = [];
	const sm = SessionManager.inMemory();
	sm.appendMessage({ role: "user", content: "Historical context", timestamp: 1 });
	let idle = true;
	let fail = false;
	const pi = {
		registerCommand(name: string, definition: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) { commands.set(name, definition.handler); },
		registerMessageRenderer() {}, registerToolRenderer() {},
		registerTool(tool: Parameters<ExtensionAPI["registerTool"]>[0]) { tools.set(tool.name, tool); },
		on(name: string, handler: () => Promise<void>) { handlers.set(name, handler); },
		getActiveTools: () => ["read", "bash"],
		getAllTools: () => [], getCommands: () => [], getSettings: () => ({}),
		events: { on: () => () => {}, emit: () => {} },
		sendMessage(message: typeof messages[number], options: unknown) { deliveries.push(options); messages.push(message); sm.appendCustomMessageEntry(message.customType, message.content, true, message.details); },
	} as unknown as ExtensionAPI;
	const ctx = {
		cwd: process.cwd(), hasUI: true, mode: "rpc", thinkingLevel: "medium", isProjectTrusted: () => false,
		sessionManager: sm, isIdle: () => idle, getSystemPrompt: () => "Custom system prompt",
		model: { provider: "mock", id: "test", contextWindow: 200000, maxTokens: 8192 },
		ui: { notify: (text: string) => notices.push(text), setWidget: (_key: string, value: unknown) => widgets.push(value) },
		modelRegistry: { streamSimple: (_model: unknown, context: { messages: { content: string }[] }) => ({ result: async () => {
			requests.push(context.messages[0]!.content);
			if (fail) throw new Error("Summary failed");
			return { stopReason: "stop", content: [{ type: "text", text: "## Result\nUpdated src/a.ts; tests passed." }], usage: {
				input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			} };
		} }) },
	} as unknown as ExtensionCommandContext;
	return { pi, ctx, sm, tools, commands, handlers, messages, notices, requests, deliveries, widgets, setFail() { fail = true; }, setIdle(value: boolean) { idle = value; },
		async command(name: string, args = "") { await commands.get(name)!(args, ctx); },
	};
}

async function waitFor(predicate: () => boolean) {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.fail("Background task did not settle");
}

test("ex-task 默认关闭", async () => {
	const h = harness(); await registerEnabledFeatures(h.pi, h.ctx, { "ex-task": { enable: false } });
	assert.equal(h.commands.size, 0); assert.equal(h.tools.size, 0);
});

test("后台任务继承上下文，元信息在前完整答案在后，追加当前分支并保存文档", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ex-task-test-"));
	try {
		const h = harness(); const history = h.sm.getBranch();
		let options: WorkerOptions | undefined;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		await createExTaskFeature(async (input) => {
			options = input; await gate;
			await writeFile(input.evidencePath, "Tool: npm test\nAll tests passed");
			return { evidencePath: input.evidencePath, finalText: "## Original final answer\n\nAll required details, unchanged.\n", usage: { totalTokens: 12345 } as Usage };
		}).register(h.pi, { outputDir: directory }, h.ctx);
		await h.command("ex-task", "Fix the bug");
		await waitFor(() => options !== undefined);
		assert.equal(h.messages.length, 1);
		assert.match(JSON.stringify(options!.context), /Historical context/);
		assert.equal(options!.systemPrompt, "Custom system prompt");
		assert.deepEqual(options!.tools, ["read", "bash"]); assert.equal(options!.ctx.isProjectTrusted(), false);
		// Main conversation can continue without task execution messages.
		h.sm.appendMessage({ role: "user", content: "Another question", timestamp: 2 });
		release(); await waitFor(() => h.messages.length === 2);
		assert.equal(h.messages[1]!.customType, "ex-task-result");
		assert.deepEqual(h.deliveries, [{ triggerTurn: false }, { triggerTurn: false }]);
		assert.ok(h.messages[1]!.content.endsWith("## Original final answer\n\nAll required details, unchanged.\n"));
		assert.match(h.messages[1]!.content, /Exploration summary/);
		assert.match(h.messages[1]!.content, /tests passed/);
		const metrics = h.messages[1]!.details as { taskTokens: number; compressedTokens: number; durationMs: number };
		assert.equal(metrics.taskTokens, 12345);
		assert.doesNotMatch(h.messages[1]!.content, /Task usage:|Exploration compression usage:|Returned content:|Elapsed:/);
		assert.match(await readFile(options!.documentPath, "utf8"), /"taskTokens":12345/);
		assert.ok(metrics.compressedTokens > 0);
		assert.ok(metrics.durationMs >= 0);
		await waitFor(() => h.widgets.at(-1) === undefined);
		assert.ok(h.widgets.some((value) => JSON.stringify(value)?.includes("Background task")));
		assert.doesNotMatch(h.messages[1]!.content, /All tests passed/);
		assert.deepEqual(h.sm.getBranch().slice(0, history.length), history);
		assert.equal(h.sm.getBranch().some((entry) => entry.type === "branch_summary"), false);
		assert.equal(h.sm.getBranch().some((entry) => entry.type === "message" && entry.message.role === "toolResult"), false);
		assert.match(await readFile(options!.documentPath, "utf8"), /## Final answer \(verbatim\)/);
		assert.match(await readFile(options!.documentPath, "utf8"), /## Exploration summary/);
		assert.match(h.requests[0]!, /All tests passed/);
	} finally { await rm(directory, { recursive: true, force: true }); }
});

for (const mode of ["failure", "summary", "cancel", "shutdown"] as const) {
	test(`后台失败或取消保留文档: ${mode}`, async () => {
		const directory = await mkdtemp(join(tmpdir(), "ex-task-test-"));
		try {
			const h = harness(); let options: WorkerOptions | undefined;
			await createExTaskFeature(async (input) => {
				options = input;
				if (mode === "cancel" || mode === "shutdown") {
					await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve(), { once: true }));
					input.signal.throwIfAborted();
				}
				if (mode === "failure") throw new Error("Worker failed");
				await writeFile(input.evidencePath, "Result");
				return { evidencePath: input.evidencePath, finalText: "Result" };
			}).register(h.pi, { outputDir: directory }, h.ctx);
			if (mode === "summary") h.setFail();
			await h.command("ex-task", "Do work"); await waitFor(() => options !== undefined);
			if (mode === "cancel") await h.command("ex-task-cancel");
			else if (mode === "shutdown") await h.handlers.get("session_shutdown")!();
			else await waitFor(() => h.messages.length === 2);
			if (mode === "summary") {
				assert.ok(h.messages.at(-1)!.content.endsWith("Result"));
				assert.match(h.messages.at(-1)!.content, /compression was unavailable/);
				const diagnostics = await readFile(join(options!.documentPath, "..", "summary-events.jsonl"), "utf8");
				assert.match(diagnostics, /summary_request/);
				assert.match(diagnostics, /summary_error/);
				assert.match(diagnostics, /Summary failed/);
				assert.doesNotMatch(h.messages.at(-1)!.content, /summary_request|summary_error/);
				assert.doesNotMatch(h.messages.at(-1)!.content, /Background task failed/);
			} else assert.match(await readFile(options!.documentPath, "utf8"), /## Status/);
			if (mode === "shutdown") assert.equal(h.messages.length, 1);
			if (mode === "cancel") assert.match(h.messages.at(-1)!.content, /Background task cancelled/);
			assert.equal(h.sm.getBranch().some((entry) => entry.type === "branch_summary"), false);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});
}

test("无参数和忙碌状态不启动；outputDir 严格校验", async () => {
	const h = harness(); await createExTaskFeature().register(h.pi, {}, h.ctx);
	await h.command("ex-task"); h.setIdle(false); await h.command("ex-task", "Busy");
	assert.equal(h.messages.length, 0);
	for (const value of [null, false, 1, ""]) assert.throws(() => createExTaskFeature().register(h.pi, { outputDir: value }, h.ctx), /non-empty string/);
});

test("后台 worker 禁止递归启动 ex-task", async () => {
	await inChildTask(async () => { const h = harness(); await createExTaskFeature().register(h.pi, {}, h.ctx); assert.equal(h.commands.size, 0); assert.equal(h.tools.size, 0); });
	const h = harness(); await createExTaskFeature().register(h.pi, {}, h.ctx); assert.equal(h.commands.size, 4);
});

test("长任务分块摘要并累计用量", async () => {
	const h = harness(); const result = await summarizeTask(h.ctx, "Fix", "Evidence ".repeat(18000), new AbortController().signal);
	assert.ok(h.requests.length >= 4); assert.equal(result.usage?.totalTokens, h.requests.length * 15);
});

test("没有中间探索证据时不调用摘要模型", async () => {
	const h = harness(); const result = await summarizeTask(h.ctx, "Answer directly", "", new AbortController().signal);
	assert.equal(result.text, ""); assert.equal(h.requests.length, 0);
});

test("摘要序列化不包含思考块", () => {
	const sm = SessionManager.inMemory();
	sm.appendCustomMessageEntry("test", "Public evidence", true);
	assert.match(buildTaskTranscript(sm.getEntries()), /Public evidence/);
});

async function callTask(h: ReturnType<typeof harness>, instructions: string, signal = new AbortController().signal, id = "delegate") {
	return h.tools.get("ex_task")!.execute(id, { instructions }, signal, undefined, h.ctx as unknown as ExtensionToolContext);
}

test("模型工具在主响应期间运行，返回完整结果且不注入重复消息，裁去未完成工具批次", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ex-task-tool-"));
	try {
		const h = harness(); h.setIdle(false);
		h.sm.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: "delegate", name: "ex_task", arguments: { instructions: "Work" } }],
			api: "openai-completions", provider: "mock", model: "test", stopReason: "toolUse", usage: {} as Usage, timestamp: 2 });
		let snapshot: WorkerOptions | undefined;
		await createExTaskFeature(async (input) => {
			snapshot = input;
			await writeFile(input.evidencePath, "Exploration evidence");
			return { evidencePath: input.evidencePath, finalText: "Complete delegated answer\n" };
		}).register(h.pi, { outputDir: directory }, h.ctx);
		assert.equal(h.tools.get("ex_task")!.parameters, exTaskSchema);
		const result = await callTask(h, "Work");
		assert.equal(result.isError, undefined);
		const block = result.content[0]!;
		assert.ok(block.type === "text" && block.text.endsWith("Complete delegated answer\n"));
		assert.equal(h.messages.length, 0);
		assert.doesNotMatch(JSON.stringify(snapshot!.context), /delegate/);
		assert.match(JSON.stringify(snapshot!.context), /Historical context/);
		assert.equal(snapshot!.tools.includes("ex_task"), false);
		assert.equal(snapshot!.callableTools.includes("ex_task"), false);
		assert.ok((result.details as { documentPath: string }).documentPath.endsWith("task.md"));
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test("多个模型子任务串行排队，失败不阻塞下一任务", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ex-task-tool-"));
	try {
		const h = harness(); let running = 0; let max = 0; const order: string[] = [];
		await createExTaskFeature(async (input) => {
			running++; max = Math.max(max, running); order.push(input.instructions);
			await new Promise((resolve) => setTimeout(resolve, 10)); running--;
			if (input.instructions === "Fail") throw new Error("Expected failure");
			await writeFile(input.evidencePath, "");
			return { evidencePath: input.evidencePath, finalText: input.instructions };
		}).register(h.pi, { outputDir: directory }, h.ctx);
		const results = await Promise.all([callTask(h, "Fail"), callTask(h, "Second"), callTask(h, "Third")]);
		assert.deepEqual(order, ["Fail", "Second", "Third"]); assert.equal(max, 1);
		assert.equal(results[0]!.isError, true); assert.equal(results[1]!.isError, undefined);
		assert.equal(h.messages.length, 0); assert.equal(h.requests.length, 0);
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test("取消排队调用不会启动 worker，取消正在执行调用保留文档", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ex-task-tool-"));
	try {
		const h = harness(); const started: WorkerOptions[] = [];
		await createExTaskFeature(async (input) => {
			started.push(input);
			await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve(), { once: true }));
			input.signal.throwIfAborted();
			return { evidencePath: input.evidencePath, finalText: "unreachable" };
		}).register(h.pi, { outputDir: directory }, h.ctx);
		const first = new AbortController(); const next = new AbortController();
		const a = callTask(h, "First", first.signal); const rejectedA = assert.rejects(a, /abort/i);
		await waitFor(() => started.length === 1);
		const b = callTask(h, "Queued", next.signal); const rejectedB = assert.rejects(b, /abort/i);
		next.abort(); await rejectedB; first.abort(); await rejectedA;
		await waitFor(() => h.widgets.at(-1) === undefined);
		assert.equal(started.length, 1);
		assert.match(await readFile(started[0]!.documentPath, "utf8"), /Background task cancelled/);
		assert.equal(h.messages.length, 0);
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test("父工具引用也不能从子任务调用，空白指令拒绝执行", async () => {
	const h = harness(); await createExTaskFeature().register(h.pi, {}, h.ctx);
	await inChildTask(() => assert.rejects(callTask(h, "Nested"), /Nested/));
	await assert.rejects(callTask(h, "  "), /must not be empty/);
});
