import type { FeatureConfig } from "../../config.ts";
import { parseModelRef } from "./util.ts";

export interface AdapterConfig {
	imageModel?: string;
	imageGenerationModel?: string;
	imageDescriptionPrompt?: string;
	imageOutputDir?: string;
}

const CONFIG_KEYS = ["imageModel", "imageGenerationModel", "imageDescriptionPrompt", "imageOutputDir"] as const;
const ENV_OVERRIDES = {
	imageModel: "PI_IMAGE_MODEL",
	imageGenerationModel: "PI_IMAGE_GENERATION_MODEL",
	imageOutputDir: "PI_IMAGE_OUTPUT_DIR",
} as const;

/** Unified feature options, followed by optional environment overrides. */
export function resolveAdapterConfig(
	options: FeatureConfig,
	env: NodeJS.ProcessEnv = process.env,
): AdapterConfig {
	const config: AdapterConfig = {};
	for (const key of CONFIG_KEYS) {
		const value = options[key];
		if (value === undefined) continue;
		if (typeof value !== "string" || !value.trim()) {
			throw new Error(`image-model-adapter.${key} must be a non-empty string`);
		}
		config[key] = value.trim();
	}
	for (const [key, name] of Object.entries(ENV_OVERRIDES)) {
		const value = env[name];
		if (value?.trim()) config[key as keyof AdapterConfig] = value.trim();
	}
	for (const key of ["imageModel", "imageGenerationModel"] as const) {
		const value = config[key];
		if (value !== undefined && !parseModelRef(value)) {
			throw new Error(`image-model-adapter.${key} must look like "provider/model-id"`);
		}
	}
	return config;
}
