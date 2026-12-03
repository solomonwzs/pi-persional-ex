/**
* Traditional OpenAI images API provider ("openai-images").
*
* pi-ai's images API registry only ships "openrouter-images" (chat
* completions with `modalities: ["image", "text"]`). Many OpenAI-compatible
* and self-hosted endpoints instead expose the classic images endpoint:
*
*   POST {baseUrl}/images/generations   { model, prompt, n, response_format }
*
* This module registers an "openai-images" API provider for that shape:
*
* - plain-text prompts are sent as a string prompt;
* - reference images are sent as a multimodal prompt array of
*   `input_text` / `input_image` parts (the gpt-image-1 form);
* - `response_format: "b64_json"` is requested where supported (gpt-image*
*   models always return base64 and reject the parameter, so it is omitted
*   for them);
* - both `b64_json` and `url` response entries are handled — urls are
*   downloaded and inlined;
* - `revised_prompt` is surfaced as a text block; `usage`
*   (input_tokens/output_tokens) is mapped to pi-ai's Usage with per-model
*   cost;
* - retriable statuses (408/425/429/5xx) and network errors are retried up
*   to `options.maxRetries`, and `signal`/`timeoutMs` abort requests.
*
* The registration is a side effect of importing this module and is
* idempotent (registerImagesApiProvider overwrites the previous entry).
*/

import type {
	AssistantImages,
	FetchFunction,
	ImageContent,
	ImageApi,
	ImagesContext,
	ImagesInputContent,
	ImageModel,
	ImagesOptions,
	Usage,
} from "@earendil-works/pi-ai";
import { registerImagesApiProvider } from "@earendil-works/pi-ai/compat";
import { detectImageMime } from "./util.ts";

/** API id used for models served through POST {baseUrl}/images/generations. */
export const OPENAI_IMAGES_API = "openai-images" as const;

type OpenAIImagesModel = ImageModel<ImageApi>;

/** Refuse to inline unreasonably large downloads (url-form responses). */
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;

// --- payload helpers --------------------------------------------------------

type PromptPart = { type: "input_text"; text: string } | {
	type: "input_image";
	image_url: string;
};

interface BuiltPrompt {
	prompt: string | PromptPart[];
	/** Multimodal prompt arrays are the gpt-image-1 form; they imply base64 output. */
	multimodal: boolean;
}

/** Replace unpaired surrogates, which some JSON stacks reject. */
function sanitizeText(text: string): string {
	return text.replace(
		/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/g,
		"\uFFFD",
	);
}

function buildPrompt(input: ImagesInputContent[]): BuiltPrompt {
	const parts: PromptPart[] = [];
	const texts: string[] = [];
	let hasImage = false;
	for (const block of input) {
		if (block.type === "text") {
			const text = sanitizeText(block.text);
			texts.push(text);
			parts.push({ type: "input_text", text });
		} else {
			hasImage = true;
			parts.push({
				type: "input_image",
				image_url: `data:${block.mimeType};base64,${block.data}`,
			});
		}
	}
	if (!hasImage) {
		return { prompt: texts.join("\n"), multimodal: false };
	}
	return { prompt: parts, multimodal: true };
}

/**
* gpt-image models always return base64 data and reject response_format;
* dall-e models default to url responses. Ask for b64_json everywhere else.
*/
function wantsResponseFormat(modelId: string, multimodal: boolean): boolean {
	if (multimodal) {
		return false;
	}
	return !/gpt-image/i.test(modelId);
}

function imagesEndpoint(baseUrl: string): string {
	return `${baseUrl.replace(/\/+$/, "")}/images/generations`;
}

function buildHeaders(
	model: OpenAIImagesModel,
	apiKey: string,
	options?: ImagesOptions,
): Record<string, string> {
	const headers: Record<string, string> = { ...(model.headers ?? {}) };
	for (const [key, value] of Object.entries(options?.headers ?? {})) {
		if (value === null) {
			// A null value suppresses a model/provider default header.
			delete headers[key];
		} else {
			headers[key] = value;
		}
	}
	headers["Content-Type"] = "application/json";
	headers["Authorization"] = `Bearer ${apiKey}`;
	return headers;
}

// --- fetch helpers ----------------------------------------------------------

async function fetchWithTimeout(
	fetchImpl: FetchFunction,
	url: string,
	init: RequestInit,
	options: { signal?: AbortSignal; timeoutMs?: number },
): Promise<Response> {
	const signal = options.signal;
	if (signal?.aborted) {
		throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
	}
	const controller = new AbortController();
	const onAbort = () => controller.abort(signal!.reason);
	signal?.addEventListener("abort", onAbort, { once: true });
	const timer = options.timeoutMs !== undefined
		? setTimeout(
			() =>
				controller.abort(
					new Error(`request timed out after ${options.timeoutMs}ms`),
				),
			options.timeoutMs,
		)
		: undefined;
	try {
		return await fetchImpl(url, { ...init, signal: controller.signal });
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
		signal?.removeEventListener("abort", onAbort);
	}
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise<void>((resolvePromise) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolvePromise();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolvePromise();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});

async function consumeBodyQuietly(response: Response): Promise<void> {
	try {
		await response.body?.cancel();
	} catch {
		// Best-effort cleanup only.
	}
}

// --- response parsing -------------------------------------------------------

interface RawImageEntry {
	b64_json?: unknown;
	url?: unknown;
	revised_prompt?: unknown;
}

interface RawImagesResponse {
	id?: unknown;
	data?: unknown;
	usage?: {
		input_tokens?: unknown;
		output_tokens?: unknown;
		total_tokens?: unknown;
	};
}

function isRetriableStatus(status: number): boolean {
	return status === 408 || status === 425 || status === 429 || status >= 500;
}

function summarizeBody(body: string): string {
	const trimmed = body.replace(/\s+/g, " ").trim();
	if (!trimmed) {
		return "";
	}
	const message = extractErrorMessage(trimmed) ?? trimmed;
	return `: ${message.slice(0, 500)}`;
}

function extractErrorMessage(body: string): string | undefined {
	try {
		const parsed = JSON.parse(body) as {
			error?: { message?: unknown } | string;
			message?: unknown;
		};
		if (typeof parsed.error === "string") {
			return parsed.error;
		}
		if (
			parsed.error && typeof parsed.error === "object" &&
			typeof (parsed.error as { message?: unknown }).message === "string"
		) {
			return (parsed.error as { message: string }).message;
		}
		if (typeof parsed.message === "string") {
			return parsed.message;
		}
	} catch {
		// Not JSON — fall through to the raw body.
	}
	return undefined;
}

function imageFromBase64(base64: string): ImageContent {
	const buffer = Buffer.from(base64, "base64");
	const mimeType = detectImageMime(buffer) ?? "image/png";
	return { type: "image", data: buffer.toString("base64"), mimeType };
}

async function downloadImage(
	fetchImpl: FetchFunction,
	url: string,
	options: { signal?: AbortSignal; timeoutMs?: number },
): Promise<ImageContent> {
	const response = await fetchWithTimeout(fetchImpl, url, {}, options);
	if (!response.ok) {
		throw new Error(
			`downloading generated image failed: HTTP ${response.status} from ${url}`,
		);
	}
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
		throw new Error(
			`generated image at ${url} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,
		);
	}
	const contentType = response.headers.get("content-type")?.trim() ?? "";
	const mimeType = detectImageMime(buffer) ??
		(/^image\/[a-z0-9.+-]+$/i.test(contentType) ? contentType : "image/png");
	return { type: "image", data: buffer.toString("base64"), mimeType };
}

function parseUsage(
	raw: RawImagesResponse["usage"],
	model: OpenAIImagesModel,
): Usage | undefined {
	if (!raw) {
		return undefined;
	}
	const input = typeof raw.input_tokens === "number" ? raw.input_tokens : 0;
	const output = typeof raw.output_tokens === "number" ? raw.output_tokens : 0;
	if (input === 0 && output === 0) {
		return undefined;
	}
	const totalTokens = typeof raw.total_tokens === "number"
		? raw.total_tokens
		: input + output;
	const cost = {
		input: (model.cost.input / 1_000_000) * input,
		output: (model.cost.output / 1_000_000) * output,
		cacheRead: 0,
		cacheWrite: 0,
	};
	return {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens,
		cost: { ...cost, total: cost.input + cost.output },
	};
}

// --- provider ---------------------------------------------------------------

/**
* Generate images through the traditional OpenAI images API:
* POST {baseUrl}/images/generations. Registered under the "openai-images"
* API id when this module is imported.
*/
export async function generateImagesOpenAI(
	model: OpenAIImagesModel,
	context: ImagesContext,
	options?: ImagesOptions,
): Promise<AssistantImages> {
	const output: AssistantImages = {
		api: OPENAI_IMAGES_API,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "stop",
		timestamp: Date.now(),
	};
	const signal = options?.signal;
	try {
		if (!options?.apiKey) {
			throw new Error(`No API key for provider: ${model.provider}`);
		}
		if (signal?.aborted) {
			output.stopReason = "aborted";
			return output;
		}

		const url = imagesEndpoint(model.baseUrl);
		const built = buildPrompt(context.input);
		let payload: Record<string, unknown> = {
			model: model.id,
			prompt: built.prompt,
			n: 1,
		};
		if (wantsResponseFormat(model.id, built.multimodal)) {
			payload.response_format = "b64_json";
		}
		const replaced = await options.onPayload?.(payload, model);
		if (replaced !== undefined && replaced !== null) {
			payload = replaced as Record<string, unknown>;
		}

		const headers = buildHeaders(model, options.apiKey, options);
		const fetchImpl = options.fetch ?? globalThis.fetch;
		const maxRetries = options.maxRetries ?? 0;

		let response: Response | undefined;
		let attempt = 0;
		for (;;) {
			try {
				const candidate = await fetchWithTimeout(
					fetchImpl,
					url,
					{ method: "POST", headers, body: JSON.stringify(payload) },
					{ signal, timeoutMs: options.timeoutMs },
				);
				if (
					isRetriableStatus(candidate.status) && attempt < maxRetries &&
					!signal?.aborted
				) {
					await consumeBodyQuietly(candidate);
					await sleep(Math.min(4_000, 500 * (attempt + 1)), signal);
					if (signal?.aborted) {
						output.stopReason = "aborted";
						return output;
					}
					attempt++;
					continue;
				}
				response = candidate;
				break;
			} catch (error) {
				if (
					signal?.aborted ||
					(error instanceof Error && error.name === "AbortError")
				) {
					output.stopReason = "aborted";
					return output;
				}
				if (attempt < maxRetries) {
					await sleep(Math.min(4_000, 500 * (attempt + 1)), signal);
					attempt++;
					continue;
				}
				throw error;
			}
		}

		await options.onResponse?.(
			{
				status: response.status,
				headers: Object.fromEntries(
					[...response.headers.entries()].map((
						[key, value],
					) => [key.toLowerCase(), value]),
				),
			},
			model,
		);

		if (!response.ok) {
			const body = await response.text().catch(() => "");
			throw new Error(
				`HTTP ${response.status} from ${url}${summarizeBody(body)}`,
			);
		}

		const parsed = (await response.json()) as RawImagesResponse;
		if (typeof parsed.id === "string" && parsed.id) {
			output.responseId = parsed.id;
		}

		const entries = Array.isArray(parsed.data)
			? (parsed.data as RawImageEntry[])
			: [];
		if (entries.length === 0) {
			throw new Error(`the endpoint returned no image data (POST ${url})`);
		}
		for (const entry of entries) {
			if (
				typeof entry.revised_prompt === "string" && entry.revised_prompt.trim()
			) {
				output.output.push({
					type: "text",
					text: `Revised prompt: ${entry.revised_prompt.trim()}`,
				});
			}
			if (typeof entry.b64_json === "string" && entry.b64_json) {
				output.output.push(imageFromBase64(entry.b64_json));
			} else if (typeof entry.url === "string" && entry.url) {
				output.output.push(
					await downloadImage(fetchImpl, entry.url, {
						signal,
						timeoutMs: options.timeoutMs,
					}),
				);
			}
		}
		output.usage = parseUsage(parsed.usage, model);
		return output;
	} catch (error) {
		output.stopReason = signal?.aborted ? "aborted" : "error";
		output.errorMessage = error instanceof Error
			? error.message
			: String(error);
		return output;
	}
}

registerImagesApiProvider({
	api: OPENAI_IMAGES_API,
	generateImages: generateImagesOpenAI,
}, "image-model-adapter");
