import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const CONFIG_FILE = "pi-persional-ex.json";

export interface FeatureConfig {
	enable?: boolean;
	[key: string]: unknown;
}

export type ExtensionConfig = Record<string, FeatureConfig>;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 不做隐式类型转换，只有布尔值 true 才能开启功能。 */
export function parseConfig(value: unknown): ExtensionConfig {
	if (!isObject(value)) throw new Error("配置顶层必须是对象");
	const config: ExtensionConfig = {};
	for (const [name, options] of Object.entries(value)) {
		if (!isObject(options)) throw new Error(`${name} 必须是对象`);
		if (options.enable !== undefined && typeof options.enable !== "boolean") {
			throw new Error(`${name}.enable 必须是布尔值`);
		}
		Object.defineProperty(config, name, {
			value: { ...options }, enumerable: true, configurable: true, writable: true,
		});
	}
	return config;
}

export interface ConfigLocations {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
	configDirName: string;
}

/** 全局 → 受信任的项目根目录 → 项目配置目录，按子功能的字段合并。 */
export async function loadConfig(locations: ConfigLocations): Promise<ExtensionConfig> {
	const paths = [join(locations.agentDir, CONFIG_FILE)];
	if (locations.projectTrusted) {
		paths.push(join(locations.cwd, CONFIG_FILE));
		paths.push(join(locations.cwd, locations.configDirName, CONFIG_FILE));
	}
	const config: ExtensionConfig = {};
	for (const path of paths) {
		let source: string;
		try {
			source = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw new Error(`无法读取配置 ${path}`, { cause: error });
		}
		try {
			const layer = parseConfig(JSON.parse(source));
			for (const [name, options] of Object.entries(layer)) {
				Object.defineProperty(config, name, {
					value: { ...config[name], ...options },
					enumerable: true, configurable: true, writable: true,
				});
			}
		} catch (error) {
			throw new Error(`配置错误 ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	return config;
}
