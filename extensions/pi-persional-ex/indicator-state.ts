import type { ExtensionAPI, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";

export interface IndicatorStyle {
	frames: readonly string[];
	intervalMs: number;
}

const DEFAULT_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
interface Binding {
	style?: IndicatorStyle;
	listeners: Set<(style: IndicatorStyle | undefined) => void>;
}
const bindings = new WeakMap<ExtensionAPI, Binding>();
function binding(pi: ExtensionAPI): Binding {
	let value = bindings.get(pi);
	if (!value) { value = { listeners: new Set() }; bindings.set(pi, value); }
	return value;
}

/** Raw frames only: consumers apply their current theme independently. */
export function publishIndicatorStyle(pi: ExtensionAPI, indicator: WorkingIndicatorOptions | undefined) {
	const value = binding(pi);
	value.style = { frames: [...(indicator?.frames ?? DEFAULT_FRAMES)], intervalMs: indicator?.intervalMs ?? 80 };
	for (const listener of value.listeners) listener(value.style);
}

export function clearIndicatorStyle(pi: ExtensionAPI) {
	const value = binding(pi);
	value.style = undefined;
	for (const listener of value.listeners) listener(undefined);
}

export function watchIndicatorStyle(pi: ExtensionAPI, listener: (style: IndicatorStyle | undefined) => void): () => void {
	const value = binding(pi);
	value.listeners.add(listener);
	listener(value.style);
	return () => { value.listeners.delete(listener); };
}
