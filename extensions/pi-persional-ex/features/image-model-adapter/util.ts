/**
 * Shared helpers for image-model-adapter.
 */

import { createHash } from "node:crypto";

/** A "provider/model-id" reference as used in configuration files. */
export interface ModelRef {
	provider: string;
	id: string;
}

/**
 * Parse a "provider/model-id" string.
 * Returns undefined for malformed references.
 */
export function parseModelRef(ref: string): ModelRef | undefined {
	const trimmed = ref.trim();
	if (!trimmed) {
		return undefined;
	}
	const slash = trimmed.indexOf("/");
	if (slash <= 0 || slash === trimmed.length - 1) {
		return undefined;
	}
	return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
}

export function formatModelRef(ref: ModelRef): string {
	return `${ref.provider}/${ref.id}`;
}

/** Stable hash of an image payload, used to cache descriptions across turns. */
export function hashImageContent(image: { data: string; mimeType: string }): string {
	return createHash("sha256").update(`${image.mimeType}\u0000${image.data}`).digest("hex");
}

interface ImageSignature {
	mime: string;
	extension: string;
	matches: (buffer: Buffer) => boolean;
}

const IMAGE_SIGNATURES: ImageSignature[] = [
	{
		mime: "image/png",
		extension: "png",
		matches: (buffer) => buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47,
	},
	{
		mime: "image/jpeg",
		extension: "jpg",
		matches: (buffer) => buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
	},
	{
		mime: "image/gif",
		extension: "gif",
		matches: (buffer) => buffer.length > 6 && buffer.toString("ascii", 0, 3) === "GIF",
	},
	{
		mime: "image/webp",
		extension: "webp",
		matches: (buffer) => buffer.length > 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP",
	},
	{
		mime: "image/bmp",
		extension: "bmp",
		matches: (buffer) => buffer.length > 2 && buffer[0] === 0x42 && buffer[1] === 0x4d,
	},
];

/** Detect the MIME type of an image buffer via magic bytes. */
export function detectImageMime(buffer: Buffer): string | undefined {
	return IMAGE_SIGNATURES.find((signature) => signature.matches(buffer))?.mime;
}

/** File extension (without dot) for an image MIME type. */
export function extensionForMime(mime: string): string {
	const known = IMAGE_SIGNATURES.find((signature) => signature.mime === mime);
	if (known) {
		return known.extension;
	}
	const sub = mime.split("/")[1] ?? "";
	return /^[a-z0-9]{2,5}$/i.test(sub) ? sub.toLowerCase() : "png";
}

const IMAGE_EXTENSION_PATTERN = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Strip a trailing image extension (".png", ".jpg", …) from a path. */
export function removeImageExtension(path: string): string {
	return path.replace(IMAGE_EXTENSION_PATTERN, "");
}

/** "20260214-153012" style timestamp slug for default file names. */
export function timestampSlug(date = new Date()): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	const datePart = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("");
	const timePart = [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join("");
	return `${datePart}-${timePart}`;
}

/** Strip a leading "@" that models sometimes prefix to file paths. */
export function stripAtPrefix(path: string): string {
	return path.startsWith("@") ? path.slice(1) : path;
}

/** Truncate a string for compact display, appending an ellipsis when cut. */
export function truncateText(text: string, maxLength: number): string {
	return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/**
 * Run `worker` over `items` with at most `limit` concurrent invocations,
 * preserving result order.
 */
export async function mapWithConcurrency<T, R>(
	items: readonly T[],
	limit: number,
	worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
		for (;;) {
			const index = nextIndex++;
			if (index >= items.length) {
				return;
			}
			results[index] = await worker(items[index]!, index);
		}
	});
	await Promise.all(runners);
	return results;
}
