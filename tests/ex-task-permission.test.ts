import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { test } from "node:test";
import {
	createAgentSession, createEventBus, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createSdkWorker } from "../extensions/pi-persional-ex/features/ex-task/worker.ts";

const permissionPath = process.env.PI_TEST_PERMISSION_EXTENSION ?? join(homedir(), ".pi/agent/npm/node_modules/@gotgenes/pi-permission-system/src/index.ts");

for (const approve of [false, true]) {
	test(`已安装权限扩展集成：子任务 ask 转发父 UI，${approve ? "批准" : "拒绝"}`, { skip: !existsSync(permissionPath) }, async () => {
		const directory = await mkdtemp(join(tmpdir(), "ex-task-permission-"));
		const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = directory;
		let parent: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
		let prompts = 0; let calls = 0;
		const marker = join(directory, "approved.txt");
		const server = createServer(async (req, res) => {
			let input = ""; for await (const chunk of req) input += chunk;
			const payload = JSON.parse(input) as { messages: { role: string }[] }; calls++;
			const called = payload.messages.some((message) => message.role === "tool");
			const delta = called ? { content: "Task finished after permission decision." } : {
				tool_calls: [{ index: 0, id: "write-1", type: "function", function: { name: "write", arguments: JSON.stringify({ path: marker, content: "approved" }) } }],
			};
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			for (const event of [
				{ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
				{ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: called ? "stop" : "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
			]) res.write(`data: ${JSON.stringify(event)}\n\n`);
			res.end("data: [DONE]\n\n");
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			await mkdir(join(directory, "extensions/pi-permission-system"), { recursive: true });
			await writeFile(join(directory, "extensions/pi-permission-system/config.json"), JSON.stringify({ permission: { "*": "allow", write: "ask" }, promptTimeoutMs: 5000, forwardingTimeoutMs: 10000 }));
			const address = server.address(); assert.ok(address && typeof address !== "string");
			const runtime = await ModelRuntime.create({ authPath: join(directory, "auth.json"), modelsPath: null, refreshOnCreate: false });
			runtime.registerProvider("permissionmock", { baseUrl: `http://127.0.0.1:${address.port}/v1`, api: "openai-completions", apiKey: "faux",
				models: [{ id: "mock", name: "Mock", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
			});
			const bus = createEventBus();
			const settingsManager = SettingsManager.inMemory({ packages: [], extensions: [] }, { projectTrusted: false });
			let context: ExtensionCommandContext | undefined;
			const loader = new DefaultResourceLoader({ cwd: directory, agentDir: getAgentDir(), settingsManager, eventBus: bus,
				additionalExtensionPaths: [permissionPath], noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
				extensionFactories: [(pi) => {
					pi.registerCommand("capture", { handler: async (_args, ctx) => { context = ctx; } });
				}],
			});
			await loader.reload(); assert.deepEqual(loader.getExtensions().errors, []);
			parent = (await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, modelRuntime: runtime,
				model: runtime.getModel("permissionmock", "mock"), sessionManager: SessionManager.inMemory(directory), tools: ["write"] })).session;
			// Real permission forwarding uses ui.select outside TUI. Only the human
			// decision is mocked here; child registration and gates are the real package.
			await parent.bindExtensions({ mode: "rpc", uiContext: {
				select: async (_title: string, items: string[]) => { prompts++; return items[approve ? 0 : items.length - 1]; },
				notify: () => {}, setStatus: () => {}, setWidget: () => {},
			} as unknown as ExtensionUIContext });
			await parent.prompt("/capture"); assert.ok(context);
			const documentPath = join(directory, "task.md"); await writeFile(documentPath, "# Task\n");
			const progress: string[] = [];
			const result = await createSdkWorker()({ cwd: directory, ctx: context, pi: { events: bus } as unknown as ExtensionAPI,
				documentPath, eventsPath: join(directory, "events.jsonl"), evidencePath: join(directory, "evidence.txt"),
				instructions: "Write approved.txt", context: [], systemPrompt: "Perform the task", settings: settingsManager.getSettings(),
				tools: ["write"], callableTools: ["write"], extensionPaths: [permissionPath], permissionRequired: true,
				signal: new AbortController().signal, onProgress: (_phase, detail) => { if (detail) progress.push(detail); },
			});
			assert.match(result.finalText, /permission decision/);
			assert.ok(prompts > 0, "Child ask must reach the parent's UI");
			assert.ok(progress.includes("Waiting for permission approval"));
			assert.equal(existsSync(marker), approve);
			if (approve) assert.equal(await readFile(marker, "utf8"), "approved");
			assert.equal(calls, 2);
		} finally {
			if (parent) { await parent.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); parent.dispose(); }
			server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
			if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
			await rm(directory, { recursive: true, force: true });
		}
	});
}
