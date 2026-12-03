import type { Feature } from "../../features.ts";
import { resolveAdapterConfig } from "./config.ts";
import { createDescribeState, describeImagesForContext } from "./describe.ts";
import { createGenerateImageTool, lookupBuiltinImageModel } from "./generate.ts";
import { parseModelRef } from "./util.ts";

const imageModelAdapter: Feature = {
	name: "image-model-adapter",
	register(pi, options) {
		const config = resolveAdapterConfig(options);
		const describe = createDescribeState();
		if (config.imageGenerationModel) {
			pi.registerTool(createGenerateImageTool({ getConfig: () => config }));
		}
		pi.on("context", async (event, ctx) => {
			try {
				const messages = await describeImagesForContext({ messages: event.messages, ctx, config, state: describe });
				return messages ? { messages } : undefined;
			} catch (error) {
				if (ctx.hasUI) {
					ctx.ui.notify(`pi-persional-ex: image adaptation failed: ${error instanceof Error ? error.message : String(error)}`, "error");
				}
				return undefined;
			}
		});
		pi.on("session_shutdown", (_event, ctx) => {
			describe.cache.clear();
			describe.inFlight.clear();
			describe.warned.clear();
			if (ctx.hasUI && ctx.mode === "tui") ctx.ui.setWorkingMessage();
		});
		pi.registerCommand("image-model-adapter", {
			description: "Show image-model-adapter configuration and status",
			handler: async (_args, ctx) => {
				const lines: string[] = [];
	
				const active = ctx.model;
				lines.push(
					`active model: ${active ? `${active.provider}/${active.id}` : "(none)"} — ` +
						`image input: ${active?.input.includes("image") ? "supported" : "not supported"}`,
				);
	
				lines.push(`imageModel (input adaptation): ${config.imageModel ?? "(not set)"}`);
				if (config.imageModel) {
					const ref = parseModelRef(config.imageModel);
					const visionModel = ref ? ctx.modelRegistry.find(ref.provider, ref.id) : undefined;
					lines.push(
						visionModel
							? `  resolved: ${visionModel.name} — image input: ${visionModel.input.includes("image") ? "yes" : "NO (configure a vision model)"}`
							: "  not found in the model registry",
					);
				}
	
				lines.push(`imageGenerationModel (generate_image tool): ${config.imageGenerationModel ?? "(not set)"}`);
				if (config.imageGenerationModel) {
					const ref = parseModelRef(config.imageGenerationModel);
					const builtin = ref ? lookupBuiltinImageModel(ref) : undefined;
					const registryModel = !builtin && ref ? ctx.modelRegistry.find(ref.provider, ref.id) : undefined;
					lines.push(
						builtin
							? `  resolved: built-in image model (${builtin.api} — chat completions with image modality)`
							: registryModel
								? `  resolved via model registry: ${registryModel.name} — traditional images API (POST ${registryModel.baseUrl.replace(/\/+$/, "")}/images/generations)`
								: "  not found (neither image model catalog nor model registry)",
					);
				}
	
				lines.push(`images described this session: ${describe.cache.size}`);
				if (config.imageOutputDir) {
					lines.push(`imageOutputDir: ${config.imageOutputDir}`);
				}
	
				if (ctx.hasUI) {
					ctx.ui.notify(lines.join("\n"), "info");
				}
			},
		});
	},
};

export default imageModelAdapter;
