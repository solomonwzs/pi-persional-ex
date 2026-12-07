import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { test } from "node:test";
import { createAgentSession, createEventBus, DefaultResourceLoader, ModelRegistry, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionCommandContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createSdkWorker, withoutCwdSection } from "../extensions/pi-persional-ex/features/ex-task/worker.ts";
import { createExTaskFeature } from "../extensions/pi-persional-ex/features/ex-task.ts";
import { inheritModelRuntime } from "../extensions/pi-persional-ex/features/ex-task/compat.ts";

// Real SDK + local faux OpenAI endpoint. No credentials or external model requests.
async function fixture() {
	const directory = await mkdtemp(join(tmpdir(), "ex-task-sdk-"));
	const requests: Record<string, unknown>[] = [];
	const server = createServer(async (req, res) => {
		let input = ""; for await (const chunk of req) input += chunk;
		const request = JSON.parse(input) as Record<string, unknown>; requests.push(request);
		const messages = request.messages as { role: string }[];
		const called = messages.some((message) => message.role === "tool");
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const parent = (request.tools as { function?: { name?: string } }[] | undefined)?.some((tool) => tool.function?.name === "ex_task");
		const toolName = parent ? "ex_task" : "read";
		const delta = called ? { content: "Final answer: file read successfully." } : {
			tool_calls: [{ index: 0, id: parent ? "delegate-1" : "read-1", type: "function", function: { name: toolName,
				arguments: JSON.stringify(parent ? { instructions: "Read input.txt and report the evidence" } : { path: join(directory, "input.txt") }) } }],
		};
		for (const event of [
			{ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
			{ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: called ? "stop" : "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
		]) res.write(`data: ${JSON.stringify(event)}\n\n`);
		res.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address(); assert.ok(address && typeof address !== "string");
	const runtime = await ModelRuntime.create({ authPath: join(directory, "auth.json"), modelsPath: null, refreshOnCreate: false });
	runtime.registerProvider("taskmock", {
		baseUrl: `http://127.0.0.1:${address.port}/v1`, api: "openai-completions", apiKey: "faux",
		models: [{ id: "mock", name: "Mock", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8192,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});
	await writeFile(join(directory, "input.txt"), "Task evidence from a real tool");
	const sm = SessionManager.inMemory(directory); sm.appendMessage({ role: "user", content: "Historical context", timestamp: 1 });
	const bus = createEventBus(); const lifecycle: string[] = [];
	for (const name of ["session-created", "bound", "disposed"]) bus.on(`subagents:child:${name}`, () => lifecycle.push(name));
	const ctx = { cwd: directory, model: runtime.getModel("taskmock", "mock"), thinkingLevel: "off",
		sessionManager: sm, modelRegistry: new ModelRegistry(runtime), isProjectTrusted: () => false,
	} as unknown as ExtensionCommandContext;
	const options = {
		cwd: directory, ctx, pi: { events: bus } as unknown as ExtensionAPI,
		documentPath: join(directory, "task.md"), eventsPath: join(directory, "events.jsonl"), evidencePath: join(directory, "evidence.txt"),
		instructions: "Read input.txt", context: sm.getBranch(), systemPrompt: `Parent prompt\n\n<cwd>\n${directory}\n</cwd>`,
		settings: { packages: [], extensions: [] }, tools: ["read"], callableTools: ["read"], extensionPaths: [],
		permissionRequired: false, signal: new AbortController().signal, onProgress: () => {},
	};
	await writeFile(options.documentPath, "# Task\n");
	return { options, directory, runtime, sm, requests, lifecycle,
		async close() { bus.clear(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); },
	};
}

test("真实 SDK 继承临时模型和原生活动路径，执行工具、记录结果并释放生命周期", async () => {
	const f = await fixture();
	try {
		const original = structuredClone(f.sm.getBranch());
		const progress: string[] = [];
		const tokens: number[] = [];
		const result = await createSdkWorker()({ ...f.options, tools: ["read", "ex_task"], callableTools: ["read", "ex_task"], onUsage: (usage) => tokens.push(usage.totalTokens), onProgress: (_phase, detail) => { if (detail) progress.push(detail); } });
		assert.equal(result.usage?.totalTokens, 30);
		assert.deepEqual(tokens, [15, 30]);
		assert.ok(progress.includes("Waiting for model response"));
		assert.ok(progress.includes("Tool call: read"));
		assert.ok(progress.includes("Receiving model response"));
		assert.match(result.finalText, /file read successfully/);
		assert.match(await readFile(result.evidencePath, "utf8"), /Task evidence from a real tool/);
		assert.doesNotMatch(await readFile(result.evidencePath, "utf8"), /Historical context|Final answer: file read successfully/);
		assert.match(await readFile(f.options.documentPath, "utf8"), /toolResult/);
		assert.deepEqual(f.lifecycle, ["session-created", "bound", "disposed"]);
		assert.deepEqual(f.sm.getBranch(), original);
		assert.match(JSON.stringify(f.requests[0]), /Historical context/);
		const system = (f.requests[0]!.messages as { role: string; content: string }[]).find((message) => message.role === "system")!.content;
		assert.equal(system.split("<cwd>").length - 1, 1);
		assert.match(system, /Parent prompt/);
		assert.ok(f.runtime.getProvider("taskmock"));
	} finally { await f.close(); }
});

test("真实 SDK 子会话缺少权限 ready 时拒绝运行，仍发布 disposed", async () => {
	const f = await fixture();
	try {
		await assert.rejects(createSdkWorker()({ ...f.options, permissionRequired: true }), /permission protection is not ready/);
		assert.equal(f.requests.length, 0);
		assert.deepEqual(f.lifecycle, ["session-created", "bound", "disposed"]);
	} finally { await f.close(); }
});

test("绑定失败走清理，不发布 bound", async () => {
	const f = await fixture();
	try {
		await assert.rejects(createSdkWorker(async (options) => {
			const created = await createAgentSession(options);
			created.session.bindExtensions = async () => { throw new Error("bind failed"); };
			return created;
		})(f.options), /bind failed/);
		assert.deepEqual(f.lifecycle, ["session-created", "disposed"]);
		assert.equal(f.requests.length, 0);
	} finally { await f.close(); }
});

test("绑定期间取消仍清理并发布 disposed", async () => {
	const f = await fixture();
	try {
		const controller = new AbortController();
		await assert.rejects(createSdkWorker(async (options) => {
			const created = await createAgentSession(options);
			created.session.bindExtensions = async () => {
				controller.abort();
				await new Promise<void>(() => {});
			};
			return created;
		})({ ...f.options, signal: controller.signal }), /abort/i);
		assert.deepEqual(f.lifecycle, ["session-created", "disposed"]);
		assert.equal(f.requests.length, 0);
	} finally { await f.close(); }
});

test("取消前不创建/运行子会话", async () => {
	const f = await fixture();
	try {
		const controller = new AbortController(); controller.abort();
		await assert.rejects(createSdkWorker()({ ...f.options, signal: controller.signal }), /abort/i);
		assert.equal(f.requests.length, 0); assert.deepEqual(f.lifecycle, []);
	} finally { await f.close(); }
});

test("模型兼容桥接拒绝缺失 runtime，子扩展不能删除父提供商", async () => {
	assert.throws(() => inheritModelRuntime({} as ExtensionCommandContext["modelRegistry"]), /Cannot inherit/);
	const f = await fixture();
	try {
		const inherited = inheritModelRuntime(f.options.ctx.modelRegistry);
		inherited.unregisterProvider("taskmock");
		assert.ok(f.runtime.getProvider("taskmock"));
		assert.throws(() => inherited.registerProvider("unknown", {}), /Child-only/);
	} finally { await f.close(); }
});

test("cwd 删除只匹配宿主段落", () => {
	assert.equal(withoutCwdSection("Custom", "/tmp"), "Custom");
	assert.equal(withoutCwdSection("Custom\n\n<cwd>\n/tmp\n</cwd>", "/tmp"), "Custom");
});


test("真实 SDK 父模型调用 ex_task，子会话调用 read 并回传工具结果，子会话不暴露 ex_task", async () => {
	const f = await fixture();
	let parent: Awaited<ReturnType<typeof createAgentSession>> | undefined;
	try {
		const settings = SettingsManager.inMemory({ packages: [], extensions: [] }, { projectTrusted: false });
		const loader = new DefaultResourceLoader({ cwd: f.directory, agentDir: f.directory, settingsManager: settings,
			noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
			extensionFactories: [{ name: "test-delegation", factory: (pi) => {
				pi.on("session_start", async (_event, ctx) => {
					await createExTaskFeature().register(pi, { outputDir: join(f.directory, "tasks") }, ctx);
				});
			} }],
		});
		await loader.reload();
		parent = await createAgentSession({ cwd: f.directory, agentDir: f.directory, modelRuntime: f.runtime, model: f.options.ctx.model,
			sessionManager: SessionManager.inMemory(f.directory), settingsManager: settings, resourceLoader: loader, tools: ["-__unused__"] });
		await parent.session.bindExtensions({ onError: (error) => { throw new Error(JSON.stringify(error)); } });
		assert.ok(parent.session.getAllTools().some((tool) => tool.name === "ex_task"), JSON.stringify(loader.getExtensions().extensions.map((extension) => ({ path: extension.path, tools: [...extension.tools.keys()], handlers: [...extension.handlers.keys()] }))));
		parent.session.setActiveToolsByName(["read", "ex_task"]);
		await parent.session.prompt("Delegate reading input.txt, then report the result.");
		await parent.session.waitForIdle();
		const messages = parent.session.sessionManager.getBranch().filter((entry) => entry.type === "message").map((entry) => entry.message);
		const delegated = messages.find((message) => message.role === "toolResult" && message.toolName === "ex_task");
		assert.ok(delegated && delegated.role === "toolResult", JSON.stringify({ messages, requests: f.requests }));
		assert.equal(delegated.isError, false);
		assert.match(JSON.stringify(delegated.content), /file read successfully/);
		assert.equal(parent.session.sessionManager.getBranch().some((entry) => entry.type === "custom_message" && entry.customType === "ex-task-result"), false);
		assert.ok(f.requests.length >= 4);
		const children = f.requests.filter((request) => request.tools && !(request.tools as { function?: { name?: string } }[]).some((tool) => tool.function?.name === "ex_task"));
		assert.equal(children.length, 2);
		assert.match(JSON.stringify(children), /Never delegate again/);
	} finally {
		if (parent) { await parent.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); parent.session.dispose(); }
		await f.close();
	}
});
