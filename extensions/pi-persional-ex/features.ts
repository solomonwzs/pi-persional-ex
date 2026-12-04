import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ExtensionConfig, FeatureConfig } from "./config.ts";

export interface Feature {
	name: string;
	/** 在 session_start 中调用；不要再注册当前 session_start 的处理器。 */
	register(pi: ExtensionAPI, options: FeatureConfig, ctx: ExtensionContext): void | Promise<void>;
}

export interface FeatureDefinition {
	name: string;
	load(): Promise<{ default: Feature }>;
}

/** 子模块放在 features/ 下，不能作为独立扩展入口暴露。 */
export const features: readonly FeatureDefinition[] = [
	{ name: "hello", load: () => import("./features/hello.ts") },
	{ name: "ex-task", load: () => import("./features/ex-task.ts") },
	{ name: "working-indicator", load: () => import("./features/working-indicator.ts") },
	{ name: "image-model-adapter", load: () => import("./features/image-model-adapter/index.ts") },
];

export async function registerEnabledFeatures(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	config: ExtensionConfig,
	definitions: readonly FeatureDefinition[] = features,
): Promise<void> {
	for (const definition of definitions) {
		const options = config[definition.name];
		if (options?.enable !== true) continue;
		const { default: feature } = await definition.load();
		await feature.register(pi, options, ctx);
	}
}
