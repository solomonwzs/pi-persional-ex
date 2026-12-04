import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, Text } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";

const bindings = new WeakMap<ExtensionAPI, Map<string, { renderer?: MessageRenderer }>>();

/** Register before session_start: reload rebuilds historical messages before that event. */
export function registerDeferredRenderer(pi: ExtensionAPI, customType: string): void {
	let types = bindings.get(pi);
	if (!types) { types = new Map(); bindings.set(pi, types); }
	const binding: { renderer?: MessageRenderer } = {};
	types.set(customType, binding);
	pi.registerMessageRenderer(customType, (message, options, theme) => {
		const fallback = new Box(options.outputPad, 1, (text) => theme.bg("customMessageBg", text));
		fallback.addChild(new Text(theme.fg("customMessageLabel", `[${message.customType}]`), 0, 0));
		const content = typeof message.content === "string" ? message.content
			: message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
		fallback.addChild(new Markdown(content, 0, 0, getMarkdownTheme()));
		const container = new Container();
		let applied: MessageRenderer | undefined;
		let child: Component = fallback;
		container.addChild(child);
		const refresh = () => {
			if (applied === binding.renderer) return;
			applied = binding.renderer;
			child = applied?.(message, options, theme) ?? fallback;
			container.clear();
			container.addChild(child);
		};
		return {
			render(width) { refresh(); return container.render(width); },
			handleMouse(event) { refresh(); return container.handleMouse(event); },
			invalidate() { container.invalidate(); },
		};
	});
}

/** Activate only after opt-in loading. Existing history components see the new delegate. */
export function installMessageRenderer(pi: ExtensionAPI, customType: string, renderer: MessageRenderer): void {
	const binding = bindings.get(pi)?.get(customType);
	if (binding) binding.renderer = renderer;
	else pi.registerMessageRenderer(customType, renderer);
}
