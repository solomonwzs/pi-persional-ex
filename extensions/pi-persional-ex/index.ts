import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { features, registerEnabledFeatures } from "./features.ts";
import { registerDeferredToolRenderer } from "./tool-renderer.ts";
import { registerDeferredRenderer } from "./message-renderer.ts";

/** 唯一扩展入口；每次 /reload 或会话替换都会创建新的实例。 */
export default function (pi: ExtensionAPI) {
	// Infrastructure only: no feature implementation is imported before opt-in.
	registerDeferredRenderer(pi, "ex-task-result");
	registerDeferredToolRenderer(pi, "ex_task");
	let initialized = false;
	pi.on("session_start", async (_event, ctx) => {
		if (initialized) return;
		initialized = true;
		try {
			const config = await loadConfig({
				agentDir: getAgentDir(),
				cwd: ctx.cwd,
				projectTrusted: ctx.isProjectTrusted(),
				configDirName: CONFIG_DIR_NAME,
			});
			const known = new Set(features.map((feature) => feature.name));
			for (const name of Object.keys(config)) {
				if (!known.has(name) && ctx.hasUI) {
					ctx.ui.notify(`pi-persional-ex: 未知子功能 ${name}，已忽略`, "warning");
				}
			}
			await registerEnabledFeatures(pi, ctx, config);
		} catch (error) {
			// 交给 pi 的扩展错误处理显示；配置解析失败时不会注册任何子功能。
			throw new Error(`pi-persional-ex: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	});
}
