import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Theme, AgentSession } from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Text } from "@earendil-works/pi-tui";
import type { TUI } from "@earendil-works/pi-tui";

export const WATCH_WIDGET = "ex-task-progress";
type PreviewColor = "accent" | "success" | "error" | "warning" | "muted" | "dim" | "toolOutput";
interface PreviewLine { label: string; text: string; color: PreviewColor }
function renderPreviewLine(line: PreviewLine, theme?: Theme): string {
	if (!theme) return `${line.label}${line.text}`;
	return theme.fg(line.color, line.label) + theme.fg(line.color === "error" ? "error" : "toolOutput", line.text);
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
	let assistant = "";
	const activity: PreviewLine[] = [];
	const add = (text: string, color: PreviewColor = "muted", label = "") => {
		if (disposed) return;
		activity.push({ text: preview(text), color, label: preview(label) });
		if (activity.length > 12) activity.shift(); dirty = true;
	};
	const lines = (theme?: Theme) => [
		{ label: "Status: ", text: preview(status), color: "muted" as const },
		{ label: "Usage: ", text: `Elapsed ${Math.round(((endedAt ?? performance.now()) - startedAt) / 1000)}s · task ${taskTokens?.toLocaleString("en-US") ?? "pending"} tokens${compressionTokens === undefined ? "" : ` · compression ${compressionTokens.toLocaleString("en-US")} tokens`}`, color: "dim" as const },
		...activity,
		...(assistant ? [{ label: "Assistant: ", text: assistant, color: "accent" as const }] : []),
		{ label: "Record: ", text: preview(path), color: "dim" as const },
		{ label: "", text: "Read-only · /ex-task-watch off closes without cancelling · previews may be truncated", color: "dim" as const },
	].map((line) => line.color === "dim" && theme ? theme.fg("dim", `${line.label}${line.text}`) : renderPreviewLine(line, theme));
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
							if (visible) body.addChild(new Text(lines(theme).join("\n"), 0, 0));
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
			status = "Initializing"; taskTokens = undefined; compressionTokens = undefined; assistant = ""; activity.length = 0; dirty = true;
		},
		show(ctx: ExtensionContext): boolean {
			if (disposed || !id || !ctx.hasUI) return false;
			context = ctx; visible = true; configureTimer(); draw();
			return true;
		},
		hide,
		header(ctx: ExtensionContext, value: string) { if (disposed || !ctx.hasUI) return; context = ctx; header = value; draw(); },
		stopHeader() { header = undefined; draw(); },
		status(value: string) { if (disposed || value === status) return; status = value; add(value, "muted", "Status: "); },
		usage(task: number | undefined, compression?: number) { if (disposed) return; taskTokens = task; compressionTokens = compression; dirty = true; },
		event(event: WorkerEvent) {
			if (disposed) return;
			if (event.type === "tool_execution_start") add(preview(event.args), "accent", `Running ${event.toolName}: `);
			if (event.type === "tool_execution_update") add(textContent(event.partialResult), "warning", `Progress ${event.toolName}: `);
			if (event.type === "tool_execution_end") add(textContent(event.result), event.isError ? "error" : "success", `${event.isError ? "Failed" : "Completed"} ${event.toolName}: `);
			if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
				assistant = textContent(event.message); dirty = true;
				if (event.type === "message_end" && event.message.errorMessage) add(event.message.errorMessage, "error", "Model error: ");
			}
		},
		note(text: string, failed = false) { add(text, failed ? "error" : "warning", "Summary: "); },
		finish(value: string) { if (disposed) return; status = value; endedAt = performance.now(); dirty = true; },
		dispose() { header = undefined; hide(); disposed = true; context = undefined; activity.length = 0; assistant = ""; },
	};
}
