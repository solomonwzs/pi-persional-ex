/**
 * Functional tests for image-model-adapter.
 *
 * Run from the extension root after `dev/setup.sh`:
 *
 *   deno run --allow-read --allow-write --allow-env dev/test.ts
 *
 * Image generation is mocked by registering test providers for the
 * "openrouter-images" and "openai-images" APIs in pi-ai's images API
 * registry — no network needed. The real openai-images provider (POST
 * /images/generations) is exercised directly through injected fetch
 * implementations.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { resolveAdapterConfig } from "../extensions/pi-persional-ex/features/image-model-adapter/config.ts";
import { createDescribeState, describeImagesForContext, DEFAULT_IMAGE_DESCRIPTION_PROMPT } from "../extensions/pi-persional-ex/features/image-model-adapter/describe.ts";
import { createGenerateImageTool } from "../extensions/pi-persional-ex/features/image-model-adapter/generate.ts";
import { generateImagesOpenAI, OPENAI_IMAGES_API } from "../extensions/pi-persional-ex/features/image-model-adapter/openai-images.ts";
import { registerImagesApiProvider } from "@earendil-works/pi-ai/compat";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantImages, ImageContent, ImageApi, ImagesContext, ImageModel, Model } from "@earendil-works/pi-ai";
import type { ImagesOptions } from "@earendil-works/pi-ai";
import { getImageDimensions } from "@earendil-works/pi-tui";

// --- image generation mock --------------------------------------------------

const imageCalls: Array<{ model: ImageModel<ImageApi>; context: ImagesContext; options?: ImagesOptions }> = [];
let imageImpl: (model: ImageModel<ImageApi>, context: ImagesContext, options?: ImagesOptions) => Promise<AssistantImages> = async () => {
	throw new Error("imageImpl is not configured for this test");
};

registerImagesApiProvider({
	api: "openrouter-images",
	generateImages: async (model, context, options) => {
		imageCalls.push({ model, context, options });
		return imageImpl(model, context, options);
	},
});

// Mocks the "openai-images" API (the traditional POST /images/generations
// provider). This overwrites the real provider that ../openai-images.ts
// registers as an import side effect; the real implementation is exercised
// directly below through injected fetch implementations.
const openaiImageCalls: Array<{ model: ImageModel<ImageApi>; context: ImagesContext; options?: ImagesOptions }> = [];
let openaiImageImpl: (model: ImageModel<ImageApi>, context: ImagesContext, options?: ImagesOptions) => Promise<AssistantImages> = async () => {
	throw new Error("openaiImageImpl is not configured for this test");
};

registerImagesApiProvider({
	api: OPENAI_IMAGES_API,
	generateImages: async (model, context, options) => {
		openaiImageCalls.push({ model, context, options });
		return openaiImageImpl(model, context, options);
	},
});

/** 1x1 red pixel PNG. */
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TINY_PNG = Buffer.from(TINY_PNG_BASE64, "base64");

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } };

const imageContent: ImageContent = { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" };

const textOnlyModel: Model<"openai-completions"> = {
	id: "text-only",
	name: "Text Only",
	api: "openai-completions",
	provider: "test",
	baseUrl: "https://example.test/v1",
	reasoning: false,
	input: ["text"],
	cost: zeroCost,
	contextWindow: 100_000,
	maxTokens: 4_096,
};

const visionModel: Model<"openai-completions"> = {
	id: "describer",
	name: "Describer",
	api: "openai-completions",
	provider: "vision",
	baseUrl: "https://example.test/v1",
	reasoning: false,
	input: ["text", "image"],
	cost: zeroCost,
	contextWindow: 100_000,
	maxTokens: 4_096,
};

interface MockRegistry {
	find(provider: string, id: string): Model<string> | undefined;
	complete(model: Model<string>, context: unknown, options?: unknown): Promise<unknown>;
	getProviderAuth(provider: string): Promise<unknown>;
	getApiKeyForProvider(provider: string): Promise<string | undefined>;
}

function createMockCtx(overrides: {
	cwd?: string;
	model?: Model<string>;
	registry?: Partial<MockRegistry>;
} = {}) {
	const notifications: Array<{ message: string; type?: string }> = [];
	const statuses: Array<[string, string | undefined]> = [];
	const workingMessages: (string | undefined)[] = [];
	const registry: MockRegistry = {
		find: (provider, id) => (provider === "vision" && id === "describer" ? visionModel : undefined),
		complete: async () => {
			throw new Error("complete not configured for this test");
		},
		getProviderAuth: async () => undefined,
		getApiKeyForProvider: async () => undefined,
		...overrides.registry,
	};
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: overrides.cwd ?? process.cwd(),
		signal: undefined as AbortSignal | undefined,
		model: overrides.model ?? textOnlyModel,
		ui: {
			notify: (message: string, type?: string) => {
				notifications.push({ message, type });
			},
			setWorkingMessage: (text?: string) => { workingMessages.push(text); },
			setStatus: (key: string, text: string | undefined) => {
				statuses.push([key, text]);
			},
		},
		modelRegistry: registry,
		isProjectTrusted: () => true,
	};
	return {
		ctx: ctx as unknown as ExtensionToolContext,
		notifications,
		statuses,
		workingMessages,
		registry,
	};
}

test("describe: model with image support is left untouched", async () => {
	const { ctx } = createMockCtx({ model: visionModel });
	const messages: AgentMessage[] = [
		{ role: "user", content: [{ type: "text", text: "hi" }, imageContent], timestamp: Date.now() },
	];
	const result = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/describer" }, state: createDescribeState() });
	assert.equal(result, undefined);
});

test("describe: no imageModel configured changes nothing", async () => {
	const { ctx } = createMockCtx();
	const messages: AgentMessage[] = [
		{ role: "user", content: [{ type: "text", text: "hi" }, imageContent], timestamp: Date.now() },
	];
	const result = await describeImagesForContext({ messages, ctx, config: {}, state: createDescribeState() });
	assert.equal(result, undefined);
});

test("describe: image-blind model gets textual replacement, cached across calls", async () => {
	const { ctx, notifications, statuses, workingMessages } = createMockCtx({
		registry: {
			complete: async () => ({
				role: "assistant",
				content: [{ type: "text", text: "A red square on a white background." }],
				api: "openai-completions",
				provider: "vision",
				model: "describer",
				usage: zeroUsage,
				stopReason: "stop",
				timestamp: Date.now(),
			}),
		},
	});
	const state = createDescribeState();
	const messages: AgentMessage[] = [
		{ role: "system", content: "sys prompt", timestamp: 1 },
		{ role: "user", content: [{ type: "text", text: "what is this?" }, imageContent], timestamp: 2 },
	];

	const result = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/describer" }, state });

	assert.ok(result, "expected replacement messages");
	const userMessage = result!.find((m) => m.role === "user")!;
	assert.equal(userMessage.content.length, 2);
	assert.deepEqual(
		userMessage.content[0],
		{ type: "text", text: "what is this?" },
	);
	const replacement = userMessage.content[1] as { type: string; text: string };
	assert.equal(replacement.type, "text");
	assert.match(replacement.text, /A red square on a white background\./);
	assert.match(replacement.text, /generated by vision\/describer/);
	// The original message copy is untouched.
	assert.deepEqual(
		(messages[1] as { content: unknown[] }).content[1],
		imageContent,
	);

	assert.ok(notifications.some((n) => n.message.includes("described 1 image(s)")));
	assert.deepEqual(statuses, []);
	assert.deepEqual(workingMessages, ["Describing images with vision/describer…", undefined]);

	// Second LLM call: same image, no new description call, cached text reused.
	const second = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/describer" }, state });
	assert.ok(second);
	const secondUser = second.find((m) => m.role === "user")!;
	assert.deepEqual((secondUser.content[1] as { text: string }).text, replacement.text);
	assert.equal(notifications.filter((n) => n.message.includes("described")).length, 1);
	assert.equal(workingMessages.length, 2);
});

test("describe: duplicate images in one context share a single call", async () => {
	let completeCalls = 0;
	const { ctx } = createMockCtx({
		registry: {
			complete: async () => {
				completeCalls++;
				return {
					role: "assistant",
					content: [{ type: "text", text: "the same red square" }],
					api: "openai-completions",
					provider: "vision",
					model: "describer",
					usage: zeroUsage,
					stopReason: "stop",
					timestamp: Date.now(),
				};
			},
		},
	});
	const messages: AgentMessage[] = [
		{ role: "user", content: [imageContent, { type: "text", text: "and again" }, imageContent], timestamp: 1 },
		{ role: "toolResult", toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "Read image file [image/png]" }, imageContent], isError: false, timestamp: 2 },
	];
	const result = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/describer" }, state: createDescribeState() });
	assert.equal(completeCalls, 1);
	const toolResult = result!.find((m) => m.role === "toolResult")!;
	// Read tool note is stripped once the image is converted to text.
	assert.doesNotMatch((toolResult.content[0] as { text: string }).text, /does not support images/);
	assert.match((toolResult.content[0] as { text: string }).text, /Read image file/);
	assert.ok(result!.every((m) => m.role !== "user" || (m.content as Array<{ type: string }>).every((b) => b.type === "text")));
});

test("describe: missing vision model yields a clear error note and one warning", async () => {
	const { ctx, notifications } = createMockCtx({ registry: { find: () => undefined } });
	const messages: AgentMessage[] = [{ role: "user", content: [imageContent], timestamp: 1 }];
	const result = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/missing" }, state: createDescribeState() });
	const text = ((result![0] as { content: Array<{ type: string; text?: string }> }).content[0] as { text: string }).text;
	assert.match(text, /image model "vision\/missing" was not found/);
	assert.equal(notifications.filter((n) => n.type === "warning").length, 1);
});

test("describe: provider failure becomes an error note instead of breaking the call", async () => {
	const { ctx } = createMockCtx({
		registry: {
			complete: async () => ({
				role: "assistant",
				content: [{ type: "text", text: "" }],
				api: "openai-completions",
				provider: "vision",
				model: "describer",
				usage: zeroUsage,
				stopReason: "error",
				errorMessage: "boom 500",
				timestamp: Date.now(),
			}),
		},
	});
	const messages: AgentMessage[] = [{ role: "user", content: [imageContent], timestamp: 1 }];
	const result = await describeImagesForContext({ messages, ctx, config: { imageModel: "vision/describer" }, state: createDescribeState() });
	const text = ((result![0] as { content: Array<{ type: string; text?: string }> }).content[0] as { text: string }).text;
	assert.match(text, /Description failed: boom 500/);
});

test("describe: default prompt asks for verbatim text", () => {
	assert.match(DEFAULT_IMAGE_DESCRIPTION_PROMPT, /verbatim/i);
	assert.match(DEFAULT_IMAGE_DESCRIPTION_PROMPT, /transcribe it exactly/i);
});

// ---------------------------------------------------------------------------
// generate.ts
// ---------------------------------------------------------------------------

const GENERATION_REF = "openrouter/black-forest-labs/flux.2-pro";

function mockAssistantImages(images: ImageContent[], text?: string): AssistantImages {
	return {
		api: "openrouter-images",
		provider: "openrouter",
		model: "flux.2-pro",
		output: [
			...(text ? [{ type: "text" as const, text }] : []),
			...images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType })),
		],
		stopReason: "stop",
		usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 } },
		timestamp: Date.now(),
	};
}

function generationToolCtx(cwd: string, apiKey: string | null = "test-key") {
	return createMockCtx({
		cwd,
		registry: {
			getApiKeyForProvider: async () => apiKey ?? undefined,
		},
	});
}

const CUSTOM_GENERATION_REF = "custom/custom-image-model";

/** A models.json-style chat model backing the registry-fallback path. */
const customImageChatModel: Model<"openai-completions"> = {
	id: "custom-image-model",
	name: "Custom Image Model",
	api: "openai-completions",
	provider: "custom",
	baseUrl: "https://images.example.test/v1",
	reasoning: false,
	input: ["text"],
	cost: zeroCost,
	contextWindow: 100_000,
	maxTokens: 4_096,
};

function customGenerationToolCtx(cwd: string, apiKey: string | null = "custom-key") {
	return createMockCtx({
		cwd,
		registry: {
			find: (provider, id) => (provider === "custom" && id === "custom-image-model" ? customImageChatModel : undefined),
			getApiKeyForProvider: async () => apiKey ?? undefined,
		},
	});
}

test("generate: missing configuration throws a helpful error", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	const tool = createGenerateImageTool({ getConfig: () => ({}) });
	await assert.rejects(
		() => tool.execute("t1", { prompt: "a cat" }, undefined, undefined, ctx),
		/no imageGenerationModel configured/,
	);
});

test("generate: unknown model throws with available-model hint", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: "nowhere/missing-model" }) });
	await assert.rejects(
		() => tool.execute("t1", { prompt: "a cat" }, undefined, undefined, ctx),
		/not found in the image model catalog/,
	);
});

test("generate: missing API key throws", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd, null);
	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	await assert.rejects(
		() => tool.execute("t1", { prompt: "a cat" }, undefined, undefined, ctx),
		/no API key configured for provider "openrouter"/,
	);
});

test("generate: happy path saves the image and returns it as content", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	imageCalls.length = 0;
	let updates = 0;
	imageImpl = async (model, context, options) => {
		assert.equal(model.id, "black-forest-labs/flux.2-pro");
		assert.equal(model.api, "openrouter-images");
		assert.equal(options?.apiKey, "test-key");
		assert.equal((context.input[0] as { type: string; text: string }).text, "a red cat");
		return mockAssistantImages([imageContent], "here is your cat");
	};

	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	const result = await tool.execute("t1", { prompt: "a red cat" }, undefined, (update) => {
		updates++;
	}, ctx);

	assert.equal(updates, 1);
	assert.equal(imageCalls.length, 1);
	assert.equal(result.content.length, 2);
	assert.equal(result.content[0]!.type, "text");
	assert.match((result.content[0]! as { text: string }).text, /saved:/);
	assert.match((result.content[0]! as { text: string }).text, /here is your cat/);
	assert.deepEqual(result.content[1]!, imageContent);
	assert.equal(result.details.files.length, 1);
	assert.ok(result.details.files[0]!.startsWith(join(cwd, "generated-images")), `unexpected path ${result.details.files[0]!}`);
	assert.match(result.details.files[0]!, /\.png$/);
	assert.equal(result.details.model, GENERATION_REF);
	assert.ok(result.usage);
	assert.equal(result.usage!.input, 10);

	const saved = await readFile(result.details.files[0]!);
	assert.deepEqual(saved, TINY_PNG);
});

test("generate: count and explicit path produce numbered files", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	imageCalls.length = 0;
	imageImpl = async () => mockAssistantImages([imageContent]);

	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	const result = await tool.execute("t2", { prompt: "two cats", count: 2, path: "art/cats.png" }, undefined, undefined, ctx);

	assert.equal(imageCalls.length, 2);
	assert.equal(result.details.files.length, 2);
	assert.equal(result.details.files[0]!, resolve(cwd, "art/cats-1.png"));
	assert.equal(result.details.files[1]!, resolve(cwd, "art/cats-2.png"));
	assert.ok(existsSync(result.details.files[0]!));
	assert.ok(existsSync(result.details.files[1]!));
	// usage is merged across the two calls
	assert.equal(result.usage?.input, 20);
	assert.equal(result.usage?.cost.total, 0.006);
});

test("generate: reference images are read and passed to the model", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	await mkdir(join(cwd, "refs"), { recursive: true });
	await writeFile(join(cwd, "refs", "cat.png"), TINY_PNG);
	imageCalls.length = 0;
	imageImpl = async (_model, context) => mockAssistantImages([imageContent]);

	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	await tool.execute("t3", { prompt: "same cat but blue", referenceImagePaths: ["refs/cat.png"] }, undefined, undefined, ctx);

	assert.equal(imageCalls.length, 1);
	const input = imageCalls[0]!.context.input;
	assert.equal(input.length, 2);
	assert.deepEqual(input[0], imageContent);
	assert.equal((input[1]! as { type: string }).type, "text");
});

test("generate: invalid reference image errors clearly", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	await writeFile(join(cwd, "notimage.txt"), "hello");
	imageImpl = async () => mockAssistantImages([imageContent]);
	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	await assert.rejects(
		() => tool.execute("t4", { prompt: "x", referenceImagePaths: ["notimage.txt"] }, undefined, undefined, ctx),
		/not a recognized image file/,
	);
});

test("generate: provider error propagates as tool error", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	imageImpl = async (model) => ({
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "error",
		errorMessage: "upstream exploded",
		timestamp: Date.now(),
	});
	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	await assert.rejects(
		() => tool.execute("t5", { prompt: "x" }, undefined, undefined, ctx),
		/upstream exploded/,
	);
});

test("generate: no images returned errors with model text", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = generationToolCtx(cwd);
	imageImpl = async () => mockAssistantImages([], "content policy violation");
	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: GENERATION_REF }) });
	await assert.rejects(
		() => tool.execute("t6", { prompt: "x" }, undefined, undefined, ctx),
		/returned no images: content policy violation/,
	);
});

test("generate: registry models are served through the traditional images API", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-ima-gen-"));
	const { ctx } = customGenerationToolCtx(cwd);
	openaiImageCalls.length = 0;
	openaiImageImpl = async () => mockAssistantImages([imageContent]);

	const tool = createGenerateImageTool({ getConfig: () => ({ imageGenerationModel: CUSTOM_GENERATION_REF }) });
	const result = await tool.execute("c1", { prompt: "a blue cat" }, undefined, undefined, ctx);

	assert.equal(openaiImageCalls.length, 1);
	assert.equal(openaiImageCalls[0]!.model.api, "openai-images");
	assert.equal(openaiImageCalls[0]!.model.id, "custom-image-model");
	assert.equal(openaiImageCalls[0]!.model.baseUrl, "https://images.example.test/v1");
	assert.equal(openaiImageCalls[0]!.options?.apiKey, "custom-key");
	assert.equal(result.details.model, CUSTOM_GENERATION_REF);
	assert.equal(result.details.files.length, 1);
	assert.ok(result.details.files[0]!.startsWith(join(cwd, "generated-images")));
	assert.ok(existsSync(result.details.files[0]!));
});

// ---------------------------------------------------------------------------
// openai-images.ts (traditional POST {base}/images/generations provider)
// ---------------------------------------------------------------------------

const openaiImageModel: ImageModel<typeof OPENAI_IMAGES_API> = {
	type: "image",
	id: "custom-image-model",
	name: "Custom Image Model",
	api: OPENAI_IMAGES_API,
	provider: "custom",
	baseUrl: "https://images.example.test/v1",
	input: ["text"],
	output: ["image"],
	cost: { input: 1_000, output: 2_000, cacheRead: 0, cacheWrite: 0 },
};

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface RecordedRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: Record<string, unknown>;
}

function recordingFetch(respond: (request: RecordedRequest, index: number) => Response): {
	fetch: typeof globalThis.fetch;
	requests: RecordedRequest[];
} {
	const requests: RecordedRequest[] = [];
	const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
		const request: RecordedRequest = {
			url: String(input),
			method: init?.method ?? "GET",
			headers: (init?.headers ?? {}) as Record<string, string>,
			body: init?.body !== undefined ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
		};
		requests.push(request);
		return respond(request, requests.length - 1);
	}) as typeof globalThis.fetch;
	return { fetch, requests };
}

test("openai-images: posts the classic payload to {base}/images/generations", async () => {
	const { fetch, requests } = recordingFetch(() =>
		jsonResponse(200, {
			id: "img-123",
			data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: "a very red cat" }],
			usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
		}),
	);

	const result = await generateImagesOpenAI(
		openaiImageModel,
		{ input: [{ type: "text", text: "a red cat" }] },
		{ apiKey: "key-1", fetch },
	);

	assert.equal(result.stopReason, "stop");
	assert.equal(requests.length, 1);
	assert.equal(requests[0]!.url, "https://images.example.test/v1/images/generations");
	assert.equal(requests[0]!.method, "POST");
	assert.equal(requests[0]!.headers["Authorization"], "Bearer key-1");
	assert.equal(requests[0]!.headers["Content-Type"], "application/json");
	assert.deepEqual(requests[0]!.body, {
		model: "custom-image-model",
		prompt: "a red cat",
		n: 1,
		response_format: "b64_json",
	});

	assert.equal(result.responseId, "img-123");
	assert.equal(result.output.length, 2);
	assert.equal(result.output[0]!.type, "text");
	assert.match((result.output[0] as { text: string }).text, /a very red cat/);
	const image = result.output[1] as ImageContent;
	assert.equal(image.type, "image");
	assert.equal(image.mimeType, "image/png"); // sniffed from magic bytes
	assert.equal(image.data, TINY_PNG_BASE64);
	assert.ok(result.usage);
	assert.equal(result.usage!.input, 10);
	assert.equal(result.usage!.output, 20);
	assert.equal(result.usage!.totalTokens, 30);
	assert.ok(Math.abs(result.usage!.cost.input - 0.01) < 1e-9);
	assert.ok(Math.abs(result.usage!.cost.output - 0.04) < 1e-9);
});

test("openai-images: gpt-image models omit response_format; references become multimodal prompts", async () => {
	const { fetch, requests } = recordingFetch(() => jsonResponse(200, { data: [{ b64_json: TINY_PNG_BASE64 }] }));
	const model = { ...openaiImageModel, id: "gpt-image-1" };

	await generateImagesOpenAI(model, { input: [{ type: "text", text: "draw" }] }, { apiKey: "k", fetch });
	assert.equal(requests[0]!.body.response_format, undefined);
	assert.equal(requests[0]!.body.prompt, "draw");

	await generateImagesOpenAI(model, { input: [imageContent, { type: "text", text: "make it blue" }] }, { apiKey: "k", fetch });
	assert.deepEqual(requests[1]!.body.prompt, [
		{ type: "input_image", image_url: `data:image/png;base64,${TINY_PNG_BASE64}` },
		{ type: "input_text", text: "make it blue" },
	]);
	assert.equal(requests[1]!.body.response_format, undefined);
	assert.equal(requests[1]!.body.n, 1);
});

test("openai-images: url responses are downloaded and inlined", async () => {
	const { fetch, requests } = recordingFetch((request) =>
		request.url.endsWith("/images/generations")
			? jsonResponse(200, { data: [{ url: "https://cdn.example.test/img.png" }] })
			: new Response(TINY_PNG, { status: 200, headers: { "content-type": "image/png" } }),
	);

	const result = await generateImagesOpenAI(openaiImageModel, { input: [{ type: "text", text: "x" }] }, { apiKey: "k", fetch });

	assert.equal(result.stopReason, "stop");
	assert.deepEqual(
		requests.map((request) => request.url),
		["https://images.example.test/v1/images/generations", "https://cdn.example.test/img.png"],
	);
	const image = result.output[0] as ImageContent;
	assert.equal(image.type, "image");
	assert.equal(image.mimeType, "image/png");
	assert.equal(image.data, TINY_PNG_BASE64);
});

test("openai-images: HTTP errors map to stopReason error with the provider message", async () => {
	const { fetch } = recordingFetch(() => jsonResponse(503, { error: { message: "model overloaded" } }));
	const result = await generateImagesOpenAI(openaiImageModel, { input: [{ type: "text", text: "x" }] }, { apiKey: "k", fetch });
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage!, /HTTP 503/);
	assert.match(result.errorMessage!, /model overloaded/);
});

test("openai-images: missing API key and empty data produce errors", async () => {
	const { fetch } = recordingFetch(() => jsonResponse(200, { data: [] }));
	const noKey = await generateImagesOpenAI(openaiImageModel, { input: [{ type: "text", text: "x" }] }, { fetch });
	assert.equal(noKey.stopReason, "error");
	assert.match(noKey.errorMessage!, /No API key/);

	const noData = await generateImagesOpenAI(openaiImageModel, { input: [{ type: "text", text: "x" }] }, { apiKey: "k", fetch });
	assert.equal(noData.stopReason, "error");
	assert.match(noData.errorMessage!, /no image data/);
});

test("openai-images: pre-aborted signal never issues a request", async () => {
	const controller = new AbortController();
	controller.abort();
	const { fetch, requests } = recordingFetch(() => jsonResponse(200, { data: [{ b64_json: TINY_PNG_BASE64 }] }));
	const result = await generateImagesOpenAI(
		openaiImageModel,
		{ input: [{ type: "text", text: "x" }] },
		{ apiKey: "k", fetch, signal: controller.signal },
	);
	assert.equal(result.stopReason, "aborted");
	assert.equal(result.output.length, 0);
	assert.equal(requests.length, 0);
});

test("openai-images: retriable statuses are retried up to maxRetries", async () => {
	const { fetch, requests } = recordingFetch((_request, index) =>
		index === 0
			? jsonResponse(429, { error: { message: "slow down" } })
			: jsonResponse(200, { data: [{ b64_json: TINY_PNG_BASE64 }] }),
	);
	const result = await generateImagesOpenAI(
		openaiImageModel,
		{ input: [{ type: "text", text: "x" }] },
		{ apiKey: "k", fetch, maxRetries: 1 },
	);
	assert.equal(result.stopReason, "stop");
	assert.equal(requests.length, 2);
	assert.equal((result.output[0] as ImageContent).type, "image");
});


test("config: unified options with environment overrides and strict validation", () => {
	assert.deepEqual(resolveAdapterConfig({}, {}), {});
	assert.deepEqual(resolveAdapterConfig({ imageModel: "vision/file", imageOutputDir: "out" }, {
		PI_IMAGE_MODEL: " vision/env ", PI_IMAGE_GENERATION_MODEL: "custom/image", PI_IMAGE_OUTPUT_DIR: "art",
	}), { imageModel: "vision/env", imageGenerationModel: "custom/image", imageOutputDir: "art" });
	assert.equal(resolveAdapterConfig({ imageDescriptionPrompt: "OCR only" }, {}).imageDescriptionPrompt, "OCR only");
	for (const key of ["imageModel", "imageGenerationModel", "imageDescriptionPrompt", "imageOutputDir"]) {
		for (const value of [null, false, 1, ""]) {
			assert.throws(() => resolveAdapterConfig({ [key]: value }, {}), /must be a non-empty string/);
		}
	}
	assert.throws(() => resolveAdapterConfig({ imageModel: "invalid" }, {}), /provider\/model-id/);
	assert.throws(() => resolveAdapterConfig({}, { PI_IMAGE_MODEL: "invalid" }), /provider\/model-id/);
});
