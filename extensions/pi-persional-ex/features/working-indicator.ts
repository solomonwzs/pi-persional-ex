import type { ExtensionContext, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import type { Feature } from "../features.ts";
import { clearIndicatorStyle, publishIndicatorStyle } from "../indicator-state.ts";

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

const USAGE = "Usage: /working-indicator [dot|pulse|none|spinner|reset]";

const workingIndicator: Feature = {
	name: "working-indicator",
	register(pi, options, ctx) {
		const initialMode = options.mode === undefined ? "spinner" : parseMode(options.mode);
		if (initialMode === undefined) {
			throw new Error("working-indicator.mode must be dot, pulse, none, spinner, default, or reset");
		}

		const intervalMs = options.intervalMs;
		if (intervalMs !== undefined && (
			typeof intervalMs !== "number" || !Number.isInteger(intervalMs) ||
			intervalMs < 1 || intervalMs > 2_147_483_647
		)) {
			throw new Error("working-indicator.intervalMs must be an integer between 1 and 2147483647 (milliseconds)");
		}

		let mode: WorkingIndicatorMode = initialMode;
		const apply = (context: ExtensionContext) => {
			if (!context.hasUI || context.mode !== "tui") return;
			const indicator = getIndicator(mode, intervalMs);
			publishIndicatorStyle(pi, indicator);
			if (indicator?.frames) {
				indicator.frames = indicator.frames.map((frame) => context.ui.theme.fg("accent", frame));
			}
			context.ui.setWorkingIndicator(indicator);
		};

		// register 已在 session_start 内调用，直接初始化当前会话。
		apply(ctx);
		// 自定义帧已包含 ANSI 颜色，每轮响应开始时重新取当前主题配色。
		pi.on("agent_start", (_event, context) => {
			apply(context);
		});
		pi.registerCommand("working-indicator", {
			description: "Set the working indicator: dot, pulse, none, spinner, or reset",
			handler: async (args, context) => {
				if (!context.hasUI) return;
				if (context.mode !== "tui") {
					context.ui.notify("The working indicator is only supported in TUI mode", "warning");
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

		// /reload 后若功能被关闭，不遗留自定义指示器。
		pi.on("session_shutdown", (_event, context) => {
			clearIndicatorStyle(pi);
			if (!context.hasUI || context.mode !== "tui") return;
			context.ui.setWorkingIndicator();
		});
	},
};

export default workingIndicator;
