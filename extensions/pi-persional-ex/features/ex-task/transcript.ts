import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** Serialize task-only evidence, including tool results but excluding private reasoning/system prompts. */
export function buildTaskTranscript(entries: readonly SessionEntry[]): string {
	const sections: string[] = [];
	for (const entry of entries) {
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "system" || !("content" in message)) continue;
			const content = typeof message.content === "string" ? message.content : message.content
				.filter((block) => block.type !== "thinking")
				.map((block) => {
					if (block.type === "text") return block.text;
					if (block.type === "toolCall") return `Tool ${block.name}: ${JSON.stringify(block.arguments)}`;
					return "[image attachment]";
				}).join("\n");
			sections.push(`[${message.role}]\n${content}`);
		} else if (entry.type === "custom_message") {
			sections.push(`[extension message]\n${typeof entry.content === "string" ? entry.content : entry.content.map((b) => b.type === "text" ? b.text : "[image attachment]").join("\n")}`);
		} else if (entry.type === "compaction" || entry.type === "branch_summary") {
			sections.push(`[previous summary; may include historical context]\n${entry.summary}`);
		}
	}
	return sections.join("\n\n");
}
