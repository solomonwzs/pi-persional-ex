import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { summarizeTask, TaskSummaryError } from "../extensions/pi-persional-ex/features/ex-task.ts";
import type { SummaryDiagnostic } from "../extensions/pi-persional-ex/features/ex-task.ts";

function fixture(responses: Array<Partial<AssistantMessage> | Error>) {
	let index = 0;
	const requests: Record<string, unknown>[] = [];
	const ctx = { model: { provider: "mock", id: "diagnostic", contextWindow: 200000, maxTokens: 8192 }, modelRegistry: {
		streamSimple: (_model: unknown, _context: unknown, options: Record<string, unknown>) => { requests.push(options); return { result: async () => {
			const value = responses[index++]!;
			if (value instanceof Error) throw value;
			return { stopReason: "stop", content: [{ type: "text", text: "Summary" }], usage: {
				input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			}, ...value };
		} }; },
	} } as unknown as ExtensionContext;
	const events: SummaryDiagnostic[] = [];
	const record = async (event: SummaryDiagnostic) => { events.push(event); };
	return { ctx, events, record, requests };
}

test("逐块记录摘要响应，失败响应也累计用量并保留停止原因/部分文本，排除 thinking", async () => {
	const f = fixture([{}, { stopReason: "length", rawStopReason: "max_tokens", responseId: "response-2", content: [
		{ type: "thinking", thinking: "Private reasoning" }, { type: "text", text: "Partial summary" },
	] }]);
	await assert.rejects(summarizeTask(f.ctx, "Task", "e".repeat(60001), new AbortController().signal, f.record, 4096), (error: unknown) => {
		assert.ok(error instanceof TaskSummaryError);
		assert.equal(error.usage?.totalTokens, 30);
		assert.match(error.message, /stopReason=length, rawStopReason=max_tokens/);
		return true;
	});
	assert.deepEqual(f.events.map((event) => event.type), ["summary_request", "summary_response", "summary_request", "summary_response", "summary_error"]);
	const response = f.events[3]!;
	assert.equal(response.pass, 1); assert.equal(response.chunk, 2); assert.equal(response.maxTokens, 4096);
	assert.equal(response.evidenceChars, 1); assert.equal(response.responseId, "response-2");
	assert.ok(response.durationMs! >= 0);
	assert.match(JSON.stringify(response.content), /Partial summary/);
	assert.doesNotMatch(JSON.stringify(f.events), /Private reasoning|thinking/);
});

test("摘要工具调用/空响应及传输错误均有诊断", async () => {
	for (const value of [
		{ content: [{ type: "toolCall" as const, id: "unexpected", name: "read", arguments: { path: "sample" } }] },
		{ content: [] }, new Error("Transport failed"),
	]) {
		const f = fixture([value]);
		await assert.rejects(summarizeTask(f.ctx, "Task", "Evidence", new AbortController().signal, f.record), TaskSummaryError);
		assert.equal(f.events.at(-1)!.type, "summary_error");
		if (value instanceof Error) assert.match(f.events.at(-1)!.errorMessage!, /Transport failed/);
		else assert.equal(f.events[1]!.usage?.totalTokens, 15);
	}
});

test("摘要输出配置传给请求，超过模型上限时裁到模型上限，非法配置拒绝", async () => {
	for (const [limit, expected] of [[1024, 1024], [10000, 8192]]) {
		const f = fixture([{}]);
		await summarizeTask(f.ctx, "Task", "Evidence", new AbortController().signal, f.record, limit);
		assert.equal(f.requests[0]!.maxTokens, expected);
		assert.equal(f.events[0]!.maxTokens, expected);
	}
	for (const limit of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		const f = fixture([]);
		await assert.rejects(summarizeTask(f.ctx, "Task", "Evidence", new AbortController().signal, f.record, limit), /positive safe integer/);
		assert.equal(f.requests.length, 0);
	}
});

test("成功记录响应而无探索不产生请求和诊断", async () => {
	const f = fixture([{}]);
	const result = await summarizeTask(f.ctx, "Task", "Evidence", new AbortController().signal, f.record);
	assert.equal(result.text, "Summary"); assert.equal(f.events.length, 2);
	assert.equal(Object.hasOwn(f.requests[0]!, "maxTokens"), false);
	assert.equal(f.events[0]!.maxTokens, undefined);
	const empty = fixture([]);
	await summarizeTask(empty.ctx, "Task", "", new AbortController().signal, empty.record);
	assert.equal(empty.events.length, 0);
});
