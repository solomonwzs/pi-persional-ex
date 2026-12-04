import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export const TASK_WIDGET = "ex-task-progress";
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Independent of the main working loader: visible even while the parent is idle. */
export function createTaskIndicator(ctx: ExtensionCommandContext, taskId: string) {
	let status = "Initializing background session";
	let frame = 0;
	let stopped = false;
	const draw = () => {
		if (stopped || !ctx.hasUI) return;
		const label = `${ctx.mode === "tui" ? FRAMES[frame++ % FRAMES.length] : "●"} Background task ${taskId.slice(0, 8)} — ${status}`;
		ctx.ui.setWidget(TASK_WIDGET, [ctx.mode === "tui" ? ctx.ui.theme.fg("accent", label) : label]);
	};
	draw();
	const timer = ctx.hasUI && ctx.mode === "tui" ? setInterval(draw, 120) : undefined;
	timer?.unref();
	return {
		update(value: string) { if (value === status || stopped) return; status = value; draw(); },
		stop() {
			if (stopped) return;
			stopped = true;
			if (timer) clearInterval(timer);
			if (ctx.hasUI) ctx.ui.setWidget(TASK_WIDGET, undefined);
		},
	};
}
