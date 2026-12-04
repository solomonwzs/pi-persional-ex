import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, MouseRegion, Spacer, Text } from "@earendil-works/pi-tui";

export interface TaskResultDetails {
	id: string;
	documentPath: string;
	finalText: string;
	explorationSummary?: string;
	compressionError?: string;
	taskTokens?: number;
	compressionTokens?: number;
	compressedTokens?: number;
	durationMs?: number;
}

export function taskStats(details: TaskResultDetails): string {
	const count = (value: number | undefined) => value === undefined ? "n/a" : Math.round(value).toLocaleString("en-US");
	const seconds = details.durationMs === undefined ? undefined : Math.max(0, Math.round(details.durationMs / 1000));
	const duration = seconds === undefined ? "n/a" : seconds < 60 ? `${seconds}s`
		: seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
			: `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`;
	return `task ${count(details.taskTokens)} tokens · compressed ~${count(details.compressedTokens)} tokens · ${duration}`;
}

export function resultMetadata(details: TaskResultDetails): string {
	const exploration = details.explorationSummary
		? `### Exploration summary\n\n${details.explorationSummary}\n\n`
		: details.compressionError
			? "Exploration compression was unavailable; the full process is in the task record.\n\n"
			: "";
	return `${exploration}Full task record: ${details.documentPath}`;
}

/** UI-only statistics: never include this in the model-facing content. */
export function resultStatistics(details: TaskResultDetails): string {
	return `Task usage: ${details.taskTokens === undefined ? "unavailable" : details.taskTokens.toLocaleString("en-US")} tokens (cumulative assistant usage, including cached tokens; excludes automatic compaction).\nExploration compression usage: ${details.compressionTokens === undefined ? "unavailable" : details.compressionTokens.toLocaleString("en-US")} tokens.\nReturned content: ${details.compressedTokens === undefined ? "unavailable" : `~${details.compressedTokens.toLocaleString("en-US")} tokens (estimated; exploration summary + record path + full final answer)`}.\nElapsed: ${taskStats(details).split(" · ").at(-1)} (including exploration compression).`;
}

/** Model-facing content: exploration and record path, with the untouched answer last. */
export function resultContent(details: TaskResultDetails): string {
	return `${resultMetadata(details)}\n\n---\n\n${details.finalText}`;
}

// Keep local state across host rebuilds (theme/width changes and global Ctrl+O).
// Weak keys release the state with the message instead of retaining old sessions.
const expansion = new WeakMap<object, { expanded: boolean }>();

export const renderTaskResult: MessageRenderer = (message, options, theme) => {
	const details = message.details as TaskResultDetails | undefined;
	// Failures/cancellations and older messages keep their original rendering.
	if (!details || typeof details.finalText !== "string" || typeof details.documentPath !== "string") return undefined;
	let state = expansion.get(message);
	if (!state) { state = { expanded: false }; expansion.set(message, state); }
	const local = state;
	const container = new Container();
	const rebuild = () => {
		container.clear();
		const metadata = new Box(options.outputPad, 1, (text) => theme.bg("customMessageBg", text));
		const header = new Text(theme.fg("dim", `${local.expanded ? "▼" : "▶"} Background task details · ${taskStats(details)} (click to ${local.expanded ? "collapse" : "expand"})`), 0, 0);
		metadata.addChild(header);
		if (local.expanded) {
			metadata.addChild(new Spacer(1));
			metadata.addChild(new Markdown(resultMetadata(details), 0, 0, getMarkdownTheme()));
			metadata.addChild(new Spacer(1));
			// UI-only metrics use the same dim style as the header, not content Markdown.
			metadata.addChild(new Text(theme.fg("dim", resultStatistics(details)), 0, 0));
		}
		container.addChild(new MouseRegion(metadata, (event) => {
			if (event.type !== "click" || event.button !== "left" || event.ctrl || event.alt || event.shift) return undefined;
			local.expanded = !local.expanded;
			rebuild();
			return { handled: true, render: true };
		}));
		container.addChild(new Spacer(1));
		// Never placed inside the collapsible box, truncated or summarized.
		container.addChild(new Markdown(details.finalText, options.outputPad, 0, getMarkdownTheme()));
	};
	rebuild();
	return container;
};
