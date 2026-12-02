import type { ExtensionContext, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import type { Feature } from "../features.ts";

export type WorkingIndicatorMode = "dot" | "none" | "pulse" | "spinner" | "default";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export function parseMode(value: unknown): WorkingIndicatorMode | undefined {
	if (typeof value !== "string") return undefined;
	switch (value.trim().toLowerCase()) {
		case "dot": return "dot";
		case "none": return "none";
		case "pulse": return "pulse";
		case "spinner": return "spinner";
		case "reset":
		case "default": return "default";
		default: return undefined;
	}
}

export function getIndicator(mode: WorkingIndicatorMode, intervalMs?: number): WorkingIndicatorOptions | undefined {
	switch (mode) {
		case "dot":
			return { frames: ["●"] };
		case "none":
			return { frames: [] };
		case "pulse":
			return {
				frames: ["·", "•", "●", "•"],
				intervalMs: intervalMs ?? 120,
			};
		case "spinner":
			return {
				frames: [...SPINNER_FRAMES],
				intervalMs: intervalMs ?? 80,
			};
		case "default":
			return undefined;
	}
}

const STATUS_KEY = "pi-persional-ex:working-indicator";
const USAGE = "用法: /working-indicator [dot|pulse|none|spinner|reset]";

const workingIndicator: Feature = {
	name: "working-indicator",
	register(pi, options, ctx) {
		const initialMode = options.mode === undefined ? "spinner" : parseMode(options.mode);
		if (initialMode === undefined) {
			throw new Error("working-indicator.mode 必须是 dot、pulse、none、spinner、default 或 reset");
		}

		const intervalMs = options.intervalMs;
		if (intervalMs !== undefined && (
			typeof intervalMs !== "number" || !Number.isInteger(intervalMs) ||
			intervalMs < 1 || intervalMs > 2_147_483_647
		)) {
			throw new Error("working-indicator.intervalMs 必须是 1–2147483647 的整数（毫秒）");
		}

		let mode: WorkingIndicatorMode = initialMode;
		const apply = (context: ExtensionContext) => {
			if (!context.hasUI || context.mode !== "tui") return;
			const indicator = getIndicator(mode, intervalMs);
			if (indicator?.frames) {
				indicator.frames = indicator.frames.map((frame) => context.ui.theme.fg("accent", frame));
			}
			context.ui.setWorkingIndicator(indicator);
			context.ui.setStatus(STATUS_KEY, context.ui.theme.fg("dim", `Indicator: ${mode}`));
		};

		// register 已在 session_start 内调用，直接初始化当前会话。
		apply(ctx);
		// 自定义帧已包含 ANSI 颜色，每轮响应开始时重新取当前主题配色。
		pi.on("agent_start", (_event, context) => {
			apply(context);
		});
		pi.registerCommand("working-indicator", {
			description: "调整工作指示器: dot、pulse、none、spinner 或 reset",
			handler: async (args, context) => {
				if (!context.hasUI) return;
				if (context.mode !== "tui") {
					context.ui.notify("工作指示器仅支持 TUI 模式", "warning");
					return;
				}
				if (!args.trim()) {
					context.ui.notify(`Working indicator: ${mode}`, "info");
					return;
				}
				const next = parseMode(args);
				if (next === undefined) {
					context.ui.notify(USAGE, "error");
					return;
				}
				mode = next;
				apply(context);
				context.ui.notify(`Working indicator set to: ${mode}`, "info");
			},
		});

		// /reload 后若功能被关闭，不遗留自定义指示器和状态栏内容。
		pi.on("session_shutdown", (_event, context) => {
			if (!context.hasUI || context.mode !== "tui") return;
			context.ui.setWorkingIndicator();
			context.ui.setStatus(STATUS_KEY, undefined);
		});
	},
};

export default workingIndicator;
