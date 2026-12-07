import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Theme, AgentSession } from "@earendil-works/pi-coding-agent";
import { Box, Container, MouseRegion, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TUI } from "@earendil-works/pi-tui";

export const WATCH_WIDGET = "ex-task-progress";
type PreviewColor = "accent" | "success" | "error" | "warning" | "muted" | "dim" | "toolOutput";
interface PreviewLine { label: string; text: string; color: PreviewColor; toolCallId?: string; startedAt?: number; suffix?: string }
function duration(ms: number): string { return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`; }
function renderPreviewLine(line: PreviewLine, theme?: Theme, width = 120): string {
	const suffix = line.suffix ? ` ${line.suffix}` : "";
	const text = truncateToWidth(`${line.label}${line.text}`, Math.max(0, width - visibleWidth(suffix)), "…");
	const styled = theme ? theme.fg(line.color === "dim" ? "dim" : line.color, text) : text;
	return truncateToWidth(styled + (theme ? theme.fg("dim", suffix) : suffix), width);
}

type WorkerEvent = Parameters<Parameters<AgentSession["subscribe"]>[0]>[0];
function preview(value: unknown): string {
	const text = typeof value === "string" ? value : JSON.stringify(value, (_key, item: unknown) => {
		if (typeof item === "string") return item.slice(0, 600);
		if (Array.isArray(item)) return item.slice(0, 8);
		return item;
	}) ?? "";
	// Plain text only; do not allow tool output to inject terminal controls.
	return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 600);
}
function textContent(value: unknown): string {
	if (!value || typeof value !== "object" || !("content" in value) || !Array.isArray(value.content)) return "";
	return value.content.filter((block) => block?.type === "text").map((block) => preview(block.text)).join(" ").slice(0, 600);
}

/** Bounded, UI-only recent activity. No private reasoning or raw provider events. */
export function createTaskWatch() {
	let context: ExtensionContext | undefined;
	let visible = false;
	let disposed = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let dirty = false;
	let header: string | undefined;
	let mounted = false;
	let requestRender: (() => void) | undefined;
	let id = "";
	let path = "";
	let status = "Initializing";
	let startedAt = 0;
	let endedAt: number | undefined;
	let taskTokens: number | undefined;
	let compressionTokens: number | undefined;
	let assistant: PreviewLine | undefined;
	const activity: PreviewLine[] = [];
	const add = (text: string, color: PreviewColor = "muted", label = "") => {
		if (disposed) return;
		activity.push({ text: preview(text), color, label: preview(label) });
		if (activity.length > 12) activity.shift(); dirty = true;
	};
	const lines = (theme?: Theme, width = 120) => [
		...(!header ? [{ label: "Status: ", text: preview(status), color: "muted" as const }] : []),
		{ label: "Usage: ", text: `Elapsed ${Math.round(((endedAt ?? performance.now()) - startedAt) / 1000)}s · task ${taskTokens?.toLocaleString("en-US") ?? "pending"} tokens${compressionTokens === undefined ? "" : ` · compression ${compressionTokens.toLocaleString("en-US")} tokens`}`, color: "dim" as const },
		...activity,
		{ label: "Record: ", text: preview(path), color: "dim" as const },
		{ label: "", text: "Read-only · click header or /ex-task-watch off to collapse", color: "dim" as const },
	].map((line) => renderPreviewLine(line, theme, width));
	const draw = () => {
		if (!context || disposed) return;
		if (!header && !visible) {
			if (mounted) context.ui.setWidget(WATCH_WIDGET, undefined);
			mounted = false; requestRender = undefined; return;
		}
		if (context.mode === "tui") {
			if (!mounted) {
				context.ui.setWidget(WATCH_WIDGET, (tui: TUI, theme) => {
					requestRender = () => tui.requestRender();
					let current: Container | undefined;
					return {
						render(width: number) {
							const body = new Container();
							body.addChild(new MouseRegion(new Text(theme.fg("accent", `${visible ? "▼" : "▶"} ${header ?? `Background task ${id.slice(0, 8)} — ${preview(status)}`} (click to ${visible ? "collapse" : "expand"})`), 0, 0), (event) => {
								if (event.type !== "click" || event.button !== "left" || event.ctrl || event.alt || event.shift) return undefined;
								visible = !visible; configureTimer(); draw();
								return { handled: true, render: true };
							}));
							if (visible) {
								const panel = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
								panel.addChild(new Text(lines(theme, Math.max(1, width - 2)).join("\n"), 0, 0));
								body.addChild(panel);
							}
							current = body;
							return body.render(width);
						},
						handleMouse: (event) => current?.handleMouse(event),
						invalidate: () => current?.invalidate(),
					};
				});
				mounted = true;
			}
			requestRender?.();
		} else {
			context.ui.setWidget(WATCH_WIDGET, [...(header ? [header] : []), ...(visible ? lines() : [])]);
			mounted = true;
		}
		dirty = false;
	};
	const configureTimer = () => {
		if (timer) clearInterval(timer);
		timer = visible && !disposed ? setInterval(() => { if (dirty || endedAt === undefined) draw(); }, 250) : undefined;
		timer?.unref();
	};
	const hide = () => { visible = false; configureTimer(); draw(); };
	return {
		start(taskId: string, documentPath: string) {
			if (disposed) return;
			id = taskId; path = documentPath; startedAt = performance.now(); endedAt = undefined;
			status = "Initializing"; taskTokens = undefined; compressionTokens = undefined; assistant = undefined; activity.length = 0; dirty = true;
		},
		show(ctx: ExtensionContext): boolean {
			if (disposed || !id || !ctx.hasUI) return false;
			context = ctx; visible = true; configureTimer(); draw();
			return true;
		},
		hide,
		header(ctx: ExtensionContext, value: string) { if (disposed || !ctx.hasUI) return; context = ctx; header = value; draw(); },
		stopHeader() { header = undefined; draw(); },
		status(value: string) { if (disposed || value === status) return; status = value; dirty = true; },
		usage(task: number | undefined, compression?: number) { if (disposed) return; taskTokens = task; compressionTokens = compression; dirty = true; },
		event(event: WorkerEvent) {
			if (disposed) return;
			if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
				let row = activity.find((item) => item.toolCallId === event.toolCallId);
				if (!row) {
					row = { toolCallId: event.toolCallId, startedAt: performance.now(), label: `⋯ ${preview(event.toolName)} `,
						text: event.type === "tool_execution_end" ? "" : preview(event.args), color: "accent" };
					activity.push(row); if (activity.length > 12) activity.shift();
				}
				if (event.type === "tool_execution_end") {
					row.label = `${event.isError ? "✗" : "✓"} ${preview(event.toolName)} `;
					row.color = event.isError ? "error" : "success";
					row.suffix = duration(event.durationMs ?? Math.max(0, performance.now() - row.startedAt!));
					if (event.isError) row.text += ` — ${textContent(event.result).slice(0, 120)}`;
				}
				dirty = true;
			}
			if (event.type === "message_start" && event.message.role === "assistant") assistant = undefined;
			if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
				const text = textContent(event.message).slice(0, 240);
				if (text) {
					if (!assistant) {
						assistant = { label: "Assistant: ", text, color: "accent" };
						activity.push(assistant); if (activity.length > 12) activity.shift();
					} else assistant.text = text;
					dirty = true;
				}
				if (event.type === "message_end") {
					assistant = undefined;
					if (event.message.errorMessage) add(event.message.errorMessage, "error", "Model error: ");
				}
			}
		},
		note(text: string, failed = false) { add(text, failed ? "error" : "warning", "Summary: "); },
		finish(value: string) { if (disposed) return; status = value; endedAt = performance.now(); dirty = true; hide(); },
		dispose() { header = undefined; hide(); disposed = true; context = undefined; activity.length = 0; assistant = undefined; },
	};
}
