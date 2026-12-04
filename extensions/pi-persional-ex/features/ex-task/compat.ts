import type { ExtensionContext, ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Pi 1.5 exposes only the registry facade. Keep its private runtime bridge in one place. */
export function inheritModelRuntime(registry: ExtensionContext["modelRegistry"]): ModelRuntime {
	const runtime = (registry as unknown as { runtime?: ModelRuntime }).runtime;
	if (!runtime || typeof runtime.streamSimple !== "function" || typeof runtime.getModel !== "function" || typeof runtime.getAuth !== "function") {
		throw new Error("Cannot inherit the parent ModelRuntime; this Pi version is not supported");
	}
	// Parent providers/auth are shared for calls, not for extension ownership. A child
	// reloading an extension must not replace or unregister a parent's provider.
	return new Proxy(runtime, {
		get(target, property) {
			if (property === "unregisterProvider" || property === "unregisterVirtualModel") return () => {};
			if (property === "registerProvider") return (id: string) => {
				if (!target.getProvider(id)) throw new Error(`Child-only provider registration is not supported: ${id}`);
			};
			if (property === "registerNativeProvider") return (provider: { id: string }) => {
				if (!target.getProvider(provider.id)) throw new Error(`Child-only provider registration is not supported: ${provider.id}`);
			};
			if (property === "registerVirtualModel") return (definition: { provider: string; id: string }) => {
				if (!target.getModel(definition.provider, definition.id)) throw new Error("Child-only virtual model registration is not supported");
			};
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	let onAbort: (() => void) | undefined;
	try {
		return await Promise.race([work, new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(signal.reason ?? new Error("Task aborted"));
			signal.addEventListener("abort", onAbort, { once: true });
			if (signal.aborted) onAbort();
		})]);
	} finally { if (onAbort) signal.removeEventListener("abort", onAbort); }
}

export async function withTimeout<T>(work: Promise<T>, milliseconds: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([work, new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error(`${label} timed out`)), milliseconds);
		})]);
	} finally { if (timer) clearTimeout(timer); }
}
