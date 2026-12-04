import { AsyncLocalStorage } from "node:async_hooks";

// Resource loaders/jiti may evaluate this module more than once in the same process.
const key = Symbol.for("pi-persional-ex.ex-task.child-context");
const globals = globalThis as unknown as Record<symbol, unknown>;
const context = (globals[key] ??= new AsyncLocalStorage<boolean>()) as AsyncLocalStorage<boolean>;

export function isChildTask(): boolean { return context.getStore() === true; }
export function inChildTask<T>(run: () => Promise<T>): Promise<T> { return context.run(true, run); }
