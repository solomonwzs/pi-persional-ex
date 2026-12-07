import { appendFile, writeFile } from "node:fs/promises";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import {
	createAgentSession, createCodemodeExtension, createEventBus, createMcpExtension,
	createToolSearchExtension, DefaultResourceLoader, getAgentDir, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
	AgentSession, ExtensionAPI, ExtensionContext, ExtensionFactory, SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { inChildTask } from "./child-context.ts";
import { abortable, inheritModelRuntime, withTimeout } from "./compat.ts";
import { buildTaskTranscript } from "./transcript.ts";

export interface WorkerOptions {
	cwd: string;
	documentPath: string;
	eventsPath: string;
	evidencePath: string;
	instructions: string;
	context: SessionEntry[];
	systemPrompt: string;
	ctx: ExtensionContext;
	pi: ExtensionAPI;
	settings: ReturnType<ExtensionAPI["getSettings"]>;
	tools: string[];
	callableTools: string[];
	extensionPaths: string[];
	permissionRequired: boolean;
	signal: AbortSignal;
	onEvent?(event: Parameters<Parameters<AgentSession["subscribe"]>[0]>[0]): void;
	onUsage?(usage: Usage): void;
	onProgress(phase: "initializing" | "running" | "cancelling", detail?: string): void;
}

export interface WorkerResult { evidencePath: string; finalText: string; usage?: Usage; }
export type SessionFactory = typeof createAgentSession;

export function withoutCwdSection(prompt: string, cwd: string): string {
	const section = `\n\n<cwd>\n${cwd.replace(/\\/g, "/")}\n</cwd>`;
	const index = prompt.lastIndexOf(section);
	return index < 0 ? prompt : prompt.slice(0, index) + prompt.slice(index + section.length);
}

/** Serialized file writes: event callbacks never throw or leave rejected promises. */
export class TaskLog {
	private writes = Promise.resolve();
	private error: unknown;
	private readonly options: Pick<WorkerOptions, "documentPath" | "eventsPath" | "evidencePath">;
	private readonly fail: () => void;
	constructor(options: Pick<WorkerOptions, "documentPath" | "eventsPath" | "evidencePath">, fail: () => void) {
		this.options = options; this.fail = fail;
	}
	append(path: string, content: string): void {
		this.writes = this.writes.then(() => appendFile(path, content, { mode: 0o600 })).catch((error: unknown) => {
			if (!this.error) { this.error = error; this.fail(); }
		});
	}
	async flush(): Promise<void> { await this.writes; if (this.error) throw this.error; }
	record(event: Parameters<Parameters<AgentSession["subscribe"]>[0]>[0]): void {
		// Provider headers, credentials and raw request payloads are deliberately not logged.
		this.append(this.options.eventsPath, JSON.stringify(event) + "\n");
		if (event.type === "message_end") {
			this.append(this.options.documentPath, `\n### ${event.message.role}\n\n\`\`\`json\n${JSON.stringify(event.message, null, 2)}\n\`\`\`\n`);
			const entry = { type: "message", message: event.message } as SessionEntry;
			// Final answer is returned verbatim, never sent through process compression.
			const isFinal = event.message.role === "assistant" && event.message.stopReason === "stop";
			const evidence = isFinal ? "" : buildTaskTranscript([entry]);
			if (evidence) this.append(this.options.evidencePath, evidence + "\n\n");
		} else if (event.type !== "message_update" && event.type !== "message_start" && event.type !== "tool_execution_update") {
			this.append(this.options.documentPath, `\n### ${event.type}\n\n\`\`\`json\n${JSON.stringify(event, null, 2)}\n\`\`\`\n`);
		}
	}
}

/** Independent SDK session; inherited entries never enter the parent session again. */
export function createSdkWorker(factory: SessionFactory = createAgentSession) {
	return (options: WorkerOptions): Promise<WorkerResult> => inChildTask(async () => {
		options.signal.throwIfAborted();
		const runtime = inheritModelRuntime(options.ctx.modelRegistry);
		const bus = createEventBus();
		const settingsManager = SettingsManager.inMemory(options.settings, { projectTrusted: options.ctx.isProjectTrusted() });
		let permissionReady = false;
		let childId: string | undefined;
		const offReady = bus.on("permissions:ready", (data) => {
			if (data && typeof data === "object" && "sessionId" in data && data.sessionId === childId) permissionReady = true;
		});
		let session: AgentSession | undefined;
		let unsubscribe: (() => void) | undefined;
		let final: AssistantMessage | undefined;
		let aborted = false;
		let extensionError: string | undefined;
		let abortWork: Promise<void> | undefined;
		const allowed = new Set(options.callableTools.filter((name) => name !== "ex_task"));
		const childTools = options.tools.filter((name) => name !== "ex_task");
		const active = new Set(childTools);
		const log = new TaskLog(options, () => { void stop(); });
		function stop(): Promise<void> {
			options.onProgress("cancelling");
			abortWork ??= session?.abort().catch(() => {}) ?? Promise.resolve();
			return abortWork;
		}
		const onAbort = () => { void stop(); };
		const runningTools = new Map<string, string>();
		const awaitingPermissions = new Set<string>();
		const progress = () => options.onProgress("running", awaitingPermissions.size
			? "Waiting for permission approval"
			: runningTools.size ? `Tool call: ${[...new Set(runningTools.values())].join(", ")}` : "Waiting for model response");
		const offPermissionPrompt = options.pi.events.on("permissions:ui_prompt", (data) => {
			const event = data as { requestId?: string; forwarding?: { requesterSessionId?: string } } | null;
			if (childId && event?.requestId && event.forwarding?.requesterSessionId === childId) {
				awaitingPermissions.add(event.requestId); progress();
			}
		});
		const offPermissionDecision = options.pi.events.on("permissions:decision", (data) => {
			const event = data as { requestId?: string } | null;
			if (event?.requestId && awaitingPermissions.delete(event.requestId)) progress();
		});
		const scope: ExtensionFactory = (pi) => {
			// A tool_call gate also covers nested codemode/deferred calls. No early
			// registry allowlist: MCP may register its tools after session_start.
			pi.on("tool_call", (event) => allowed.has(event.toolName) ? undefined : {
				block: true, reason: `Tool not enabled in the parent task snapshot: ${event.toolName}`,
			});
			pi.on("before_agent_start", (event) => {
				const enabled = pi.getActiveTools();
				pi.setActiveTools(enabled.filter((name) => active.has(name)));
				event.systemPromptOptions.skills = [];
				event.systemPromptOptions.contextFiles = [];
			});
		};
		const noExtensions = process.argv.some((arg) => arg === "--no-extensions" || arg === "-ne");
		const loader = new DefaultResourceLoader({
			cwd: options.cwd, agentDir: getAgentDir(), settingsManager, eventBus: bus,
			additionalExtensionPaths: options.extensionPaths,
			extensionFactories: [
				...(!noExtensions ? [
					{ name: "codemode", factory: createCodemodeExtension(), builtin: true as const, replaceable: true },
					{ name: "tool-search", factory: createToolSearchExtension(), builtin: true as const, replaceable: true },
					...(!process.argv.includes("--no-mcp") ? [{ name: "mcp", factory: createMcpExtension(), builtin: true as const, replaceable: true }] : []),
				] : []),
				{ name: "ex-task-scope", factory: scope },
			],
			noSkills: false, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			systemPromptOverride: () => withoutCwdSection(options.systemPrompt, options.cwd),
			appendSystemPromptOverride: () => [],
			// Run scope after the loaded policy hooks and MCP startup hooks.
			extensionsOverride: (result) => ({ ...result, extensions: [
				...result.extensions.filter((extension) => extension.path !== "<inline:ex-task-scope>"),
				...result.extensions.filter((extension) => extension.path === "<inline:ex-task-scope>"),
			] }),
		});
		try {
			options.onProgress("initializing");
			await loader.reload();
			options.signal.throwIfAborted();
			const loaded = loader.getExtensions();
			if (loaded.errors.length) throw new Error(`Child extensions failed to load: ${loaded.errors.map((error) => error.error).join("; ")}`);
			const created = await factory({
				cwd: options.cwd, agentDir: getAgentDir(), modelRuntime: runtime, model: options.ctx.model,
				...(options.ctx.thinkingLevel ? { thinkingLevel: options.ctx.thinkingLevel } : {}),
				sessionManager: SessionManager.inMemory(options.cwd, undefined, structuredClone(options.context)),
				settingsManager, resourceLoader: loader,
				// An empty modifier list uses defaults without freezing the registry to
				// settings.defaultTools (which might hide late MCP registrations).
				tools: ["-__ex_task_unused__"],
				excludeTools: ["ex_task", ...["Agent", "get_subagent_result", "steer_subagent"].filter((name) => !allowed.has(name))],
			});
			session = created.session;
			childId = session.sessionManager.getSessionId();
			// Protocol requires this synchronous emit before the first await/bind.
			options.pi.events.emit("subagents:child:session-created", { sessionId: childId, parentSessionId: options.ctx.sessionManager.getSessionId() });
			options.signal.addEventListener("abort", onAbort, { once: true });
			options.signal.throwIfAborted();
			await abortable(session.bindExtensions({ onError: (error) => {
				extensionError ??= `${error.extensionPath}: ${error.error}`;
				log.append(options.documentPath, `\n### Extension error\n\n${extensionError}\n`);
			} }), options.signal);
			options.pi.events.emit("subagents:child:bound", { sessionId: childId, parentSessionId: options.ctx.sessionManager.getSessionId() });
			options.signal.throwIfAborted();
			if (extensionError) throw new Error(`Child extension initialization failed: ${extensionError}`);
			if (options.permissionRequired && !permissionReady) throw new Error("Child permission protection is not ready; refusing to run the task");
			const names = new Set(session.getAllTools().map((tool) => tool.name));
			const missing = childTools.filter((name) => !name.startsWith("mcp__") && !names.has(name));
			if (missing.length) throw new Error(`Parent tools could not be inherited: ${missing.join(", ")}`);
			// Preserve hidden/denied tools; setActiveToolsByName ignores hidden entries.
			// Every nested call is still guarded by the child's tool_call policies.
			session.setActiveToolsByName(childTools.filter((name) => names.has(name)));
			await writeFile(options.evidencePath, "", { mode: 0o600 });
			let usage: Usage | undefined;
			unsubscribe = session.subscribe((event) => {
				options.onEvent?.(event);
				log.record(event);
				if (event.type === "tool_execution_start") { runningTools.set(event.toolCallId, event.toolName); progress(); }
				if (event.type === "tool_execution_end") { runningTools.delete(event.toolCallId); progress(); }
				if (event.type === "turn_start") progress();
				if (event.type === "message_update" && !runningTools.size && !awaitingPermissions.size) options.onProgress("running", "Receiving model response");
				if (event.type === "auto_retry_start") options.onProgress("running", `Retrying model request (attempt ${event.attempt})`);
				if (event.type === "compaction_start") options.onProgress("running", "Compacting child context");
				if (event.type === "compaction_end" || event.type === "auto_retry_end") progress();
				if (event.type === "agent_settled") aborted ||= event.aborted;
				if (event.type === "message_end" && event.message.role === "assistant") {
					final = event.message;
					if (!usage) usage = structuredClone(final.usage);
					else {
						for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) usage[key] += final.usage[key];
						for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) usage.cost[key] += final.usage.cost[key];
					}
					options.onUsage?.(structuredClone(usage));
				}
			});
			options.signal.throwIfAborted();
			progress();
			await abortable(session.prompt(`Complete only this delegated background task using the inherited conversation. Never delegate again or invoke ex_task; complete this subtask yourself. Tools and filesystem changes are real. Permission requests may be forwarded to the parent user. Provide a final answer with changes, verification, and blockers.\n\nTask:\n${options.instructions}`), options.signal);
			await abortable(session.waitForIdle(), options.signal);
			await log.flush();
			options.signal.throwIfAborted();
			log.append(options.documentPath, `\n## Task usage (assistant messages; see events for compaction)\n\n\`\`\`json\n${JSON.stringify(usage)}\n\`\`\`\n`);
			if (extensionError) throw new Error(`Child extension failed: ${extensionError}`);
			if (aborted || final?.stopReason !== "stop") throw new Error(final?.errorMessage || `Background task did not complete (${final?.stopReason ?? "no final answer"})`);
			return { evidencePath: options.evidencePath, usage, finalText: final.content.filter((block) => block.type === "text").map((block) => block.text).join("\n") };
		} finally {
			options.signal.removeEventListener("abort", onAbort);
			try {
				if (session) {
					await withTimeout(session.abort(), 5000, "Child abort").catch((error: unknown) => log.append(options.documentPath, `\nCleanup: ${String(error)}\n`));
					await withTimeout(session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }), 5000, "Child shutdown")
						.catch((error: unknown) => log.append(options.documentPath, `\nCleanup: ${String(error)}\n`));
				}
			} finally {
				unsubscribe?.(); session?.dispose(); offReady(); offPermissionPrompt(); offPermissionDecision(); bus.clear();
				if (childId) options.pi.events.emit("subagents:child:disposed", { sessionId: childId });
				await log.flush();
			}
		}
	});
}

export const runWorker = createSdkWorker();
