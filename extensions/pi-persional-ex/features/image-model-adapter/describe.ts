/**
 * Input image adaptation.
 *
 * When the active model has no image input support, every image block in the
 * LLM context (user attachments and images returned by tools such as `read`)
 * is replaced — non-destructively, in the per-request message copy only — with
 * a detailed textual description produced by the configured `imageModel`.
 *
 * Descriptions are cached by image hash, so each unique image is analyzed once
 * per session even though the `context` event fires before every LLM call.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, ImageContent, Model } from "@earendil-works/pi-ai";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { AdapterConfig } from "./config.ts";
import type { ModelRef } from "./util.ts";
import { formatModelRef, hashImageContent, mapWithConcurrency, parseModelRef } from "./util.ts";

export const DEFAULT_IMAGE_DESCRIPTION_PROMPT = [
	"Describe the attached image in precise detail for a text-only assistant that cannot see it.",
	"",
	"Cover:",
	"- The image type (photo, screenshot, diagram, chart, drawing, meme, ...).",
	"- Every piece of visible text, transcribed verbatim. For code or terminal output, transcribe it exactly.",
	"- The main subjects, people, objects, colors, and spatial layout.",
	"- For screenshots or UI: the application, visible controls, and current state.",
	"- For charts or diagrams: axes, values, and the structure being conveyed.",
	"",
	"Be factual and complete. Do not speculate beyond what is visible.",
].join("\n");

/** Safety cap so a runaway description cannot flood the context. */
const MAX_DESCRIPTION_LENGTH = 12_000;

/** At most this many images are described concurrently. */
const DESCRIBE_CONCURRENCY = 3;

/**
 * Text the built-in read tool appends when the active model cannot display
 * images. Once we substitute a description, that note is stale and gets removed.
 */
const READ_TOOL_NON_VISION_NOTE = "[Current model does not support images. The image will be omitted from this request.]";

export interface DescribeState {
	/** image hash -> replacement text (already wrapped with context) */
	cache: Map<string, string>;
	/** image hash -> in-flight description promise (dedupes concurrent calls) */
	inFlight: Map<string, Promise<string>>;
	/** keys for warnings that should only be shown once */
	warned: Set<string>;
}

export function createDescribeState(): DescribeState {
	return { cache: new Map(), inFlight: new Map(), warned: new Set() };
}

export interface DescribeArgs {
	messages: AgentMessage[];
	ctx: ExtensionContext;
	config: AdapterConfig;
	state: DescribeState;
}

interface ImageSlot {
	messageIndex: number;
	blockIndex: number;
	image: ImageContent;
}

function isImageBlock(block: unknown): block is ImageContent {
	if (!block || typeof block !== "object") {
		return false;
	}
	const candidate = block as Partial<ImageContent>;
	return candidate.type === "image" && typeof candidate.data === "string" && typeof candidate.mimeType === "string";
}

function warnOnce(state: DescribeState, ctx: ExtensionContext, key: string, message: string): void {
	if (state.warned.has(key)) {
		return;
	}
	state.warned.add(key);
	if (ctx.hasUI) {
		ctx.ui.notify(`image-model-adapter: ${message}`, "warning");
	}
}

/**
 * Replace image blocks with textual descriptions when the active model cannot
 * process images. Returns replacement messages, or undefined when nothing
 * changed (model supports images, no images present, or no imageModel set).
 */
export async function describeImagesForContext(args: DescribeArgs): Promise<AgentMessage[] | undefined> {
	const { ctx, config, state } = args;

	const activeModel = ctx.model;
	if (!activeModel || activeModel.input.includes("image")) {
		return undefined; // The active model handles images natively.
	}

	const imageModelRef = config.imageModel ? parseModelRef(config.imageModel) : undefined;
	if (!imageModelRef) {
		return undefined; // No adapter model configured; keep pi's default behavior.
	}

	if (ctx.signal?.aborted) {
		return undefined;
	}

	// Locate every image block in user messages and tool results.
	const slots: ImageSlot[] = [];
	args.messages.forEach((message, messageIndex) => {
		if (message?.role !== "user" && message?.role !== "toolResult") {
			return;
		}
		const content = message.content;
		if (!Array.isArray(content)) {
			return;
		}
		content.forEach((block, blockIndex) => {
			if (isImageBlock(block)) {
				slots.push({ messageIndex, blockIndex, image: block });
			}
		});
	});
	if (slots.length === 0) {
		return undefined;
	}

	// Resolve the description model once per call.
	const visionModel = ctx.modelRegistry.find(imageModelRef.provider, imageModelRef.id);
	if (!visionModel) {
		warnOnce(
			state,
			ctx,
			"image-model-missing",
			`imageModel "${config.imageModel}" was not found in the model registry; images will not be converted to text`,
		);
	} else if (!visionModel.input.includes("image")) {
		warnOnce(
			state,
			ctx,
			"image-model-no-vision",
			`imageModel "${config.imageModel}" does not accept image input; images will not be converted to text`,
		);
	}

	// Describe each unique image once; duplicate blocks share one call.
	const uniqueImages: ImageContent[] = [];
	const seenHashes = new Set<string>();
	for (const slot of slots) {
		const hash = hashImageContent(slot.image);
		if (!seenHashes.has(hash)) {
			seenHashes.add(hash);
			uniqueImages.push(slot.image);
		}
	}

	const describe = async (image: ImageContent): Promise<string> => {
		const hash = hashImageContent(image);
		const cached = state.cache.get(hash);
		if (cached !== undefined) {
			return cached;
		}
		const inFlight = state.inFlight.get(hash);
		if (inFlight) {
			return inFlight;
		}
		const promise = describeImage(image, { ctx, config, imageModelRef, visionModel }).finally(() => {
			state.inFlight.delete(hash);
		});
		state.inFlight.set(hash, promise);
		const text = await promise;
		state.cache.set(hash, text);
		return text;
	};

	// Images without a cached description drive the working-message/notify feedback.
	const pendingImages = uniqueImages.filter((image) => !state.cache.has(hashImageContent(image)));

	if (pendingImages.length > 0 && ctx.hasUI && ctx.mode === "tui") {
		ctx.ui.setWorkingMessage(`Describing images with ${formatModelRef(imageModelRef)}…`);
	}

	let hashToText: Map<string, string>;
	try {
		const described = await mapWithConcurrency(uniqueImages, DESCRIBE_CONCURRENCY, describe);
		hashToText = new Map(described.map((text, index) => [hashImageContent(uniqueImages[index]!), text]));
	} finally {
		if (pendingImages.length > 0 && ctx.hasUI && ctx.mode === "tui") {
			ctx.ui.setWorkingMessage();
		}
	}

	if (pendingImages.length > 0 && ctx.hasUI) {
		ctx.ui.notify(
			`image-model-adapter: described ${pendingImages.length} image(s) with ${formatModelRef(imageModelRef)} ` +
				`(${activeModel.provider}/${activeModel.id} has no image input)`,
			"info",
		);
	}

	// Rebuild the affected messages with image blocks swapped for text.
	let changed = false;
	const nextMessages = args.messages.map((message, messageIndex) => {
		if (message?.role !== "user" && message?.role !== "toolResult") {
			return message;
		}
		const content = message.content;
		if (!Array.isArray(content)) {
			return message;
		}

		let contentChanged = false;
		const nextContent = content.map((block, blockIndex) => {
			if (!isImageBlock(block)) {
				return block;
			}
			const text = hashToText.get(hashImageContent(block));
			if (text === undefined) {
				return block;
			}
			contentChanged = true;
			return { type: "text", text } as const;
		});
		if (!contentChanged) {
			return message;
		}

		changed = true;
		const toolResult = message.role === "toolResult";
		const patchedContent = nextContent.map((block) => {
			// Drop the read tool's "image will be omitted" note — the image has
			// been converted to text just below it.
			if (toolResult && block && typeof block === "object" && block.type === "text" && block.text?.includes(READ_TOOL_NON_VISION_NOTE)) {
				const text = block.text.replace(READ_TOOL_NON_VISION_NOTE, "").replace(/\s+$/, "");
				return { ...block, text: text || "(image content converted to a text description below)" };
			}
			return block;
		});

		return { ...message, content: patchedContent } as AgentMessage;
	});

	return changed ? nextMessages : undefined;
}

interface DescribeImageContext {
	ctx: ExtensionContext;
	config: AdapterConfig;
	imageModelRef: ModelRef;
	visionModel: Model<Api> | undefined;
}

async function describeImage(image: ImageContent, context: DescribeImageContext): Promise<string> {
	const { ctx, config, imageModelRef, visionModel } = context;
	const header =
		`[Image (${image.mimeType}) — the active model cannot process images. ` +
		`A textual description generated by ${formatModelRef(imageModelRef)} follows:]`;

	if (!visionModel) {
		return `${header}\n(Description unavailable: image model "${formatModelRef(imageModelRef)}" was not found in the model registry.)`;
	}
	if (!visionModel.input.includes("image")) {
		return `${header}\n(Description unavailable: image model "${formatModelRef(imageModelRef)}" does not accept image input.)`;
	}

	try {
		const response = await ctx.modelRegistry.complete(
			visionModel,
			{
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: config.imageDescriptionPrompt?.trim() || DEFAULT_IMAGE_DESCRIPTION_PROMPT },
							{ type: "image", data: image.data, mimeType: image.mimeType },
						],
						timestamp: Date.now(),
					},
				],
			},
			{
				signal: ctx.signal,
				cacheRetention: "none",
				sessionId: uuidv7(),
			},
		);

		if (response.stopReason === "error") {
			return `${header}\n(Description failed: ${response.errorMessage ?? "unknown error"}. The image could not be delivered to the active model.)`;
		}

		const text = response.content
			.filter((block): block is { type: "text"; text: string } => block.type === "text")
			.map((block) => block.text)
			.join("\n")
			.trim();
		if (!text) {
			return `${header}\n(Description unavailable: the image model returned no text.)`;
		}

		const clipped = text.length > MAX_DESCRIPTION_LENGTH ? `${text.slice(0, MAX_DESCRIPTION_LENGTH)}\n[…description truncated…]` : text;
		return `${header}\n${clipped}\n[End of image description]`;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return `${header}\n(Description failed: ${message}.)`;
	}
}
