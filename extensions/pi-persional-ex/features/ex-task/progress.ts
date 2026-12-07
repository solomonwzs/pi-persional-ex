import type { createTaskWatch } from "./watch.ts";
import { watchIndicatorStyle } from "../../indicator-state.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const TASK_WIDGET = "ex-task-progress";
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Independent of the main working loader: visible even while the parent is idle. */
export function createTaskIndicator(ctx: ExtensionContext, taskId: string, pi?: ExtensionAPI, watch?: ReturnType<typeof createTaskWatch>) {
	let status = "Initializing background session";
	let taskTokens: number | undefined;
	let compressionTokens: number | undefined;
	let frames: readonly string[] = FRAMES;
	let intervalMs = 120;
	let timer: ReturnType<typeof setInterval> | undefined;
	let frame = 0;
	let stopped = false;
	const draw = () => {
		if (stopped || !ctx.hasUI) return;
		const glyph = ctx.mode === "tui" ? frames[frame++ % frames.length] ?? "" : "●";
		const label = `${glyph ? `${glyph} ` : ""}Background task ${taskId.slice(0, 8)} — ${status} · task ${taskTokens === undefined ? "pending" : taskTokens.toLocaleString("en-US")} tokens${compressionTokens === undefined ? "" : ` · compression ${compressionTokens.toLocaleString("en-US")} tokens`}`;
		if (watch) watch.header(ctx, label);
		else ctx.ui.setWidget(TASK_WIDGET, [ctx.mode === "tui" ? ctx.ui.theme.fg("accent", label) : label]);
	};
	draw();
	const restart = () => {
		if (timer) clearInterval(timer);
		timer = !stopped && ctx.hasUI && ctx.mode === "tui" && frames.length > 1 ? setInterval(draw, intervalMs) : undefined;
		timer?.unref();
	};
	restart();
	const unwatch = pi && ctx.hasUI && ctx.mode === "tui" ? watchIndicatorStyle(pi, (style) => {
		if (stopped) return;
		frames = style?.frames ?? FRAMES;
		intervalMs = style?.intervalMs ?? 120;
		frame = 0;
		draw();
		restart();
	}) : undefined;
	return {
		update(value: string) { if (value === status || stopped) return; status = value; draw(); },
		updateUsage(task: number | undefined, compression?: number) {
			if (stopped || (task === taskTokens && compression === compressionTokens)) return;
			taskTokens = task;
			compressionTokens = compression;
			draw();
		},
		stop() {
			if (stopped) return;
			stopped = true;
			unwatch?.();
			if (timer) clearInterval(timer);
			if (watch) watch.stopHeader();
			else if (ctx.hasUI) ctx.ui.setWidget(TASK_WIDGET, undefined);
		},
	};
}
