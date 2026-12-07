import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";

const bindings = new WeakMap<ExtensionAPI, Map<string, { renderers?: ToolRenderers }>>();

/** Historical tool rows capture renderers before session_start during reload. */
export function registerDeferredToolRenderer(pi: ExtensionAPI, name: string): void {
	let types = bindings.get(pi);
	if (!types) { types = new Map(); bindings.set(pi, types); }
	const binding: { renderers?: ToolRenderers } = {};
	types.set(name, binding);
	pi.registerToolRenderer((toolName, next) => {
		if (toolName !== name) return next();
		const fallback = next();
		return {
			renderShell: "self",
			renderCall: (args, theme, context) => {
				let applied: ToolRenderers | undefined;
				let child: Component = fallback?.renderCall?.(args, theme, context) ?? new Text(theme.fg("dim", `${name} ${JSON.stringify(args)}`), 0, 0);
				const refresh = () => {
					if (applied === binding.renderers) return;
					applied = binding.renderers;
					child = applied?.renderCall?.(args, theme, context) ?? child;
				};
				return { render(width) { refresh(); return child.render(width); }, handleMouse(event) { refresh(); return child.handleMouse?.(event); }, invalidate() { child.invalidate(); } };
			},
			renderResult: (result, options, theme, context) => {
				let applied: ToolRenderers | undefined;
				let child: Component = fallback?.renderResult?.(result, options, theme, context) ?? new Text(result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"), context.outputPad, 0);
				const refresh = () => {
					if (applied === binding.renderers) return;
					applied = binding.renderers;
					child = applied?.renderResult?.(result, options, theme, context) ?? child;
				};
				return { render(width) { refresh(); return child.render(width); }, handleMouse(event) { refresh(); return child.handleMouse?.(event); }, invalidate() { child.invalidate(); } };
			},
		};
	});
}

export function installToolRenderer(pi: ExtensionAPI, name: string, renderers: ToolRenderers): void {
	const binding = bindings.get(pi)?.get(name);
	if (binding) binding.renderers = renderers;
	else pi.registerToolRenderer((toolName, next) => toolName === name ? renderers : next());
}
