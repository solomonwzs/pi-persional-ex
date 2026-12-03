/**
 * The `generate_image` tool.
 *
 * Backed by the configured `imageGenerationModel` ("provider/id"), which is
 * resolved against pi-ai's image model catalog (openrouter image models such
 * as flux.2 or seedream, served through OpenRouter's chat-completions images
 * shape). As a fallback, a model registered in the regular model registry
 * (e.g. a custom provider in models.json) is used through the traditional
 * OpenAI images API — POST {baseUrl}/images/generations — so custom
 * endpoints work too. See openai-images.ts.
 *
 * Generated images are saved to disk (the LLM context cannot carry binary
 * output usefully) and the saved paths are returned to the model. The image
 * blocks are also attached to the tool result so capable terminals render
 * them inline and image-capable main models can inspect what was generated.
 */

import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { defineTool, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { getImageDimensions, Text } from "@earendil-works/pi-tui";
import type { Api, AssistantImages, ImageContent, ImageApi, ImageModel, Model, TextContent, Usage } from "@earendil-works/pi-ai";
import { generateImages, getImageModel, getImageModels } from "@earendil-works/pi-ai/compat";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { sep } from "node:path";
import type { Static } from "typebox";
import { Type } from "typebox";
import type { AdapterConfig } from "./config.ts";
import { OPENAI_IMAGES_API } from "./openai-images.ts"; // side effect: registers the openai-images API provider
import type { ModelRef } from "./util.ts";
import {
	detectImageMime,
	extensionForMime,
	formatModelRef,
	parseModelRef,
	removeImageExtension,
	stripAtPrefix,
	timestampSlug,
	truncateText,
} from "./util.ts";

type AnyImagesModel = ImageModel<ImageApi>;
type ImagesInputContent = TextContent | ImageContent;

const DEFAULT_OUTPUT_DIR = "generated-images";
const MAX_COUNT = 4;
const MAX_REFERENCE_IMAGES = 4;

export const generateImageSchema = Type.Object({
	prompt: Type.String({
		description:
			"Detailed description of the image to generate: subject, style, composition, lighting, and mood. For editing-style generation, describe the desired changes and pass reference images.",
	}),
	count: Type.Optional(
		Type.Integer({
			minimum: 1,
			maximum: MAX_COUNT,
			description: `How many images to generate (1-${MAX_COUNT}). Defaults to 1.`,
		}),
	),
	path: Type.Optional(
		Type.String({
			description:
				"Where to save the image: a file path or an existing directory, relative or absolute. " +
				`Defaults to ${DEFAULT_OUTPUT_DIR}/image-<timestamp>.<ext>. The extension always matches the actual image format.`,
		}),
	),
	referenceImagePaths: Type.Optional(
		Type.Array(Type.String(), {
			maxItems: MAX_REFERENCE_IMAGES,
			description: "Optional paths of existing images to use as visual references (for edits or image-to-image generation).",
		}),
	),
});

export type GenerateImageInput = Static<typeof generateImageSchema>;

export interface GenerateImageDetails {
	prompt: string;
	count: number;
	/** "provider/id" of the image model that was used. */
	model: string;
	/** Absolute paths of the saved image files, in generation order. */
	files: string[];
	/** Text the image model returned alongside the images, if any. */
	modelText?: string;
	usage?: Usage;
}

export interface GenerateImageToolDeps {
	/** Returns the current adapter configuration (may be reloaded per session). */
	getConfig(): AdapterConfig | undefined;
}

/** Look up a model in pi-ai's built-in image model catalog. */
export function lookupBuiltinImageModel(ref: ModelRef): AnyImagesModel | undefined {
	const lookup = getImageModel as unknown as (provider: string, id: string) => AnyImagesModel | undefined;
	return lookup(ref.provider, ref.id);
}

function listAvailableImageModels(): string {
	try {
		const list = getImageModels as unknown as (provider: string) => AnyImagesModel[];
		const ids = list("openrouter").map((model) => model.id);
		if (ids.length === 0) {
			return "";
		}
		const preview = ids.slice(0, 6).join(", ");
		return ` Known openrouter image models include: ${preview}${ids.length > 6 ? `, … (+${ids.length - 6} more)` : ""}.`;
	} catch {
		return "";
	}
}

/**
 * Build an images model from a regular chat model definition (custom
 * providers declared in models.json or via registerProvider). The request is
 * then sent through the traditional OpenAI images API
 * (POST {baseUrl}/images/generations, see openai-images.ts) against that
 * endpoint.
 */
function imagesModelFromChatModel(model: Model<Api>): AnyImagesModel {
	return {
		type: "image",
		id: model.id,
		name: model.name,
		api: OPENAI_IMAGES_API,
		provider: model.provider,
		baseUrl: model.baseUrl,
		input: model.input,
		output: ["image"],
		cost: model.cost,
		headers: model.headers,
	};
}

interface ImagesRequestContext {
	apiKey?: string;
	headers: Record<string, string>;
	/** Provider-level baseUrl override (e.g. a proxy configured for the provider). */
	baseUrlOverride?: string;
}

async function resolveImagesRequestContext(
	ctx: ExtensionContext,
	model: AnyImagesModel,
	applyProviderBaseUrl: boolean,
): Promise<ImagesRequestContext> {
	const headers: Record<string, string> = { ...(model.headers ?? {}) };
	let apiKey: string | undefined;
	let baseUrlOverride: string | undefined;

	try {
		const providerAuth = await ctx.modelRegistry.getProviderAuth(model.provider);
		if (providerAuth) {
			apiKey = providerAuth.auth.apiKey;
			if (applyProviderBaseUrl && providerAuth.auth.baseUrl) {
				baseUrlOverride = providerAuth.auth.baseUrl;
			}
			for (const [key, value] of Object.entries(providerAuth.auth.headers ?? {})) {
				if (typeof value === "string") {
					headers[key] = value;
				}
			}
		}
	} catch {
		// Provider auth resolution failed; fall through to the simple key lookup.
	}

	if (!apiKey) {
		try {
			apiKey = await ctx.modelRegistry.getApiKeyForProvider(model.provider);
		} catch {
			// Leave undefined; execute() reports a clear error.
		}
	}

	return { apiKey, headers, baseUrlOverride };
}

function mergeUsage(a: Usage, b: Usage): Usage {
	const sum = (x: number, y: number) => x + y;
	const optional = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : sum(x ?? 0, y ?? 0));
	return {
		input: sum(a.input, b.input),
		output: sum(a.output, b.output),
		cacheRead: sum(a.cacheRead, b.cacheRead),
		cacheWrite: sum(a.cacheWrite, b.cacheWrite),
		cacheWrite1h: optional(a.cacheWrite1h, b.cacheWrite1h),
		reasoning: optional(a.reasoning, b.reasoning),
		totalTokens: sum(a.totalTokens, b.totalTokens),
		cost: {
			input: sum(a.cost.input, b.cost.input),
			output: sum(a.cost.output, b.cost.output),
			cacheRead: sum(a.cost.cacheRead, b.cost.cacheRead),
			cacheWrite: sum(a.cost.cacheWrite, b.cost.cacheWrite),
			total: sum(a.cost.total, b.cost.total),
		},
	};
}

function describeImageBlock(image: ImageContent): string {
	try {
		const dimensions = getImageDimensions(image.data, image.mimeType);
		if (dimensions) {
			return `${image.mimeType}, ${dimensions.widthPx}x${dimensions.heightPx}`;
		}
	} catch {
		// Best-effort only.
	}
	return image.mimeType;
}

async function loadReferenceImages(ctx: ExtensionContext, paths: string[] | undefined): Promise<ImageContent[]> {
	const images: ImageContent[] = [];
	if (!paths || paths.length === 0) {
		return images;
	}
	for (const rawPath of paths.slice(0, MAX_REFERENCE_IMAGES)) {
		const imagePath = resolve(ctx.cwd, stripAtPrefix(rawPath.trim()));
		let buffer: Buffer;
		try {
			buffer = await readFile(imagePath);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Could not read reference image "${rawPath}": ${message}`);
		}
		const mimeType = detectImageMime(buffer);
		if (!mimeType) {
			throw new Error(`Reference image "${rawPath}" is not a recognized image file (png, jpg, gif, webp, bmp).`);
		}
		images.push({ type: "image", data: buffer.toString("base64"), mimeType });
	}
	return images;
}

async function planOutputFiles(args: {
	ctx: ExtensionContext;
	config: AdapterConfig | undefined;
	requestedPath: string | undefined;
	images: ImageContent[];
}): Promise<string[]> {
	const { ctx, config, requestedPath, images } = args;
	const timestamp = timestampSlug();

	if (requestedPath && requestedPath.trim()) {
		const target = resolve(ctx.cwd, stripAtPrefix(requestedPath.trim()));
		// A path that points at an existing directory (or ends with a separator)
		// receives the default naming scheme inside that directory.
		const targetStat = await stat(target).catch(() => undefined);
		if (targetStat?.isDirectory() || target.endsWith(sep)) {
			return images.map((image, index) =>
				join(target, `image-${timestamp}${images.length > 1 ? `-${index + 1}` : ""}.${extensionForMime(image.mimeType)}`),
			);
		}
		const base = removeImageExtension(target);
		return images.map((image, index) => `${base}${images.length > 1 ? `-${index + 1}` : ""}.${extensionForMime(image.mimeType)}`);
	}

	const configuredDir = config?.imageOutputDir?.trim();
	const outputDir = configuredDir ? resolve(ctx.cwd, configuredDir) : join(ctx.cwd, DEFAULT_OUTPUT_DIR);
	return images.map((image, index) =>
		join(outputDir, `image-${timestamp}${images.length > 1 ? `-${index + 1}` : ""}.${extensionForMime(image.mimeType)}`),
	);
}

async function saveImages(args: { ctx: ExtensionContext; config: AdapterConfig | undefined; requestedPath: string | undefined; images: ImageContent[] }): Promise<string[]> {
	const { images } = args;
	const files = await planOutputFiles(args);

	const directories = new Set(files.map((file) => dirname(file)));
	await Promise.all([...directories].map((directory) => mkdir(directory, { recursive: true })));

	await Promise.all(
		images.map(async (image, index) => {
			const buffer = Buffer.from(image.data, "base64");
			const file = files[index]!;
			await withFileMutationQueue(file, async () => {
				await writeFile(file, buffer);
			});
		}),
	);

	return files;
}

export function createGenerateImageTool(deps: GenerateImageToolDeps): ToolDefinition<typeof generateImageSchema, GenerateImageDetails> {
	return defineTool({
		name: "generate_image",
		label: "Generate Image",
		description:
			"Generate an image from a text prompt using a dedicated image generation model. " +
			"Saves each image to disk and returns the file path(s). " +
			"Optionally accepts up to 4 reference image paths for edits or image-to-image generation. " +
			"Use this whenever the user wants an image created, drawn, or generated — never reply with ASCII art or a description instead of calling this tool.",
		promptSnippet: "Generate images from text prompts with a dedicated image model",
		promptGuidelines: [
			"Use generate_image when the user asks to create, draw, paint, or generate an image, illustration, icon, or picture; the tool saves the image to disk and returns its path.",
		],
		parameters: generateImageSchema,

		async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<AgentToolResult<GenerateImageDetails>> {
			const config = deps.getConfig();
			const ref = config?.imageGenerationModel ? parseModelRef(config.imageGenerationModel) : undefined;
			if (!ref) {
				throw new Error(
					'generate_image: no imageGenerationModel configured. Set "imageGenerationModel": "provider/id" ' +
						'under "image-model-adapter" in pi-persional-ex.json.',
				);
			}

			const count = Math.min(MAX_COUNT, Math.max(1, Math.round(params.count ?? 1)));
			const prompt = params.prompt.trim();
			if (!prompt) {
				throw new Error("generate_image: prompt must not be empty.");
			}

			// Resolve the image generation model: built-in image catalog first,
			// then the regular model registry (custom providers).
			let imageModel = lookupBuiltinImageModel(ref);
			let fromProviderCatalog = true;
			if (!imageModel) {
				const registryModel = ctx.modelRegistry.find(ref.provider, ref.id);
				if (!registryModel) {
					throw new Error(
						`generate_image: image model "${formatModelRef(ref)}" was not found in the image model catalog or the model registry.` +
							listAvailableImageModels(),
					);
				}
				imageModel = imagesModelFromChatModel(registryModel);
				fromProviderCatalog = false;
			}

			const request = await resolveImagesRequestContext(ctx, imageModel, fromProviderCatalog);
			if (!request.apiKey) {
				throw new Error(
					`generate_image: no API key configured for provider "${ref.provider}". ` +
						"Add one with /login or the provider's environment variable.",
				);
			}

			const input: ImagesInputContent[] = [...(await loadReferenceImages(ctx, params.referenceImagePaths)), { type: "text", text: prompt }];
			const effectiveModel = request.baseUrlOverride ? { ...imageModel, baseUrl: request.baseUrlOverride } : imageModel;

			const images: ImageContent[] = [];
			const textParts: string[] = [];
			let usage: Usage | undefined;

			for (let index = 0; index < count; index++) {
				if (signal?.aborted) {
					return {
						content: [{ type: "text", text: "Image generation was cancelled." }],
						details: { prompt, count, model: formatModelRef(ref), files: [] },
					};
				}

				onUpdate?.({
					content: [{ type: "text", text: `Generating image ${index + 1}/${count} with ${formatModelRef(ref)}…` }],
					details: { prompt, count, model: formatModelRef(ref), files: [] },
				});

				const result: AssistantImages = await generateImages(effectiveModel, { input }, {
					apiKey: request.apiKey,
					headers: request.headers,
					...(signal ? { signal } : {}),
					maxRetries: 1,
				});

				if (result.stopReason === "aborted" || signal?.aborted) {
					return {
						content: [{ type: "text", text: "Image generation was cancelled." }],
						details: { prompt, count, model: formatModelRef(ref), files: [] },
					};
				}
				if (result.stopReason === "error") {
					throw new Error(`generate_image: image generation failed: ${result.errorMessage ?? "unknown error"}`);
				}

				for (const block of result.output) {
					if (block.type === "image") {
						images.push({ type: "image", data: block.data, mimeType: block.mimeType });
					} else if (block.type === "text" && block.text.trim()) {
						textParts.push(block.text.trim());
					}
				}
				usage = usage && result.usage ? mergeUsage(usage, result.usage) : (usage ?? result.usage);
			}

			if (images.length === 0) {
				const detail = textParts.join("\n");
				throw new Error(`generate_image: the image model returned no images${detail ? `: ${detail}` : "."}`);
			}

			const files = await saveImages({ ctx, config, requestedPath: params.path, images });

			const summaryLines = [
				`Generated ${images.length} image${images.length > 1 ? "s" : ""} with ${formatModelRef(ref)} and saved:`,
				...files.map((file, index) => `- ${file} (${describeImageBlock(images[index]!)})`),
			];
			if (textParts.length > 0) {
				summaryLines.push(`Model output: ${textParts.join(" | ")}`);
			}
			summaryLines.push("The image content is attached to this tool result.");

			return {
				content: [{ type: "text", text: summaryLines.join("\n") }, ...images],
				details: {
					prompt,
					count,
					model: formatModelRef(ref),
					files,
					modelText: textParts.join("\n") || undefined,
					...(usage ? { usage } : {}),
				},
				...(usage ? { usage } : {}),
			};
		},

		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("generate_image "));
			text += theme.fg("accent", `"${truncateText(args.prompt, 60)}"`);
			if (typeof args.count === "number" && args.count > 1) {
				text += theme.fg("muted", ` x${Math.min(MAX_COUNT, Math.max(1, Math.round(args.count)))}`);
			}
			if (args.referenceImagePaths && args.referenceImagePaths.length > 0) {
				text += theme.fg("muted", ` (+${args.referenceImagePaths.length} ref)`);
			}
			return new Text(text, 0, 0);
		},
	});
}
