import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import workingIndicator, { getIndicator, parseMode } from "../extensions/pi-persional-ex/features/working-indicator.ts";
import { registerEnabledFeatures } from "../extensions/pi-persional-ex/features.ts";

function harness(mode: ExtensionContext["mode"] = "tui", hasUI = true) {
	const indicators: (WorkingIndicatorOptions | undefined)[] = [];
	const statuses: (string | undefined)[] = [];
	const notices: string[] = [];
	let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void> | void) | undefined;
	let shutdown: ((event: unknown, ctx: ExtensionContext) => unknown) | undefined;
	let agentStart: ((event: unknown, ctx: ExtensionContext) => unknown) | undefined;
	let themePrefix = "";
	const ctx = {
		mode, hasUI,
		ui: {
			setWorkingIndicator(value?: WorkingIndicatorOptions) { indicators.push(value); },
			setStatus(_key: string, value?: string) { statuses.push(value); },
			notify(value: string) { notices.push(value); },
			theme: { fg(_color: string, value: string) { return `${themePrefix}${value}`; } },
		},
	} as unknown as ExtensionCommandContext;
	const pi = {
		registerCommand(name: string, command: { handler: typeof handler }) {
			assert.equal(name, "working-indicator");
			handler = command.handler;
		},
		on(event: string, callback: typeof shutdown) {
			if (event === "agent_start") agentStart = callback;
			else {
				assert.equal(event, "session_shutdown");
				shutdown = callback;
			}
		},
	} as unknown as ExtensionAPI;
	return {
		pi, ctx, indicators, statuses, notices,
		async command(args: string) { assert.ok(handler); await handler(args, ctx); },
		async stop() { assert.ok(shutdown); await shutdown({}, ctx); },
		setTheme(prefix: string) { themePrefix = prefix; },
		async start() { assert.ok(agentStart); await agentStart({}, ctx); },
	};
}

test("工作指示器各模式及别名", () => {
	assert.equal(parseMode(" RESET "), "default");
	assert.equal(parseMode("default"), "default");
	assert.equal(parseMode(true), undefined);
	assert.equal(parseMode("bad"), undefined);
	assert.equal(getIndicator("default"), undefined);
	assert.deepEqual(getIndicator("none"), { frames: [] });
	assert.equal(getIndicator("dot")?.frames?.length, 1);
	assert.equal(getIndicator("pulse")?.frames?.length, 4);
	assert.equal(getIndicator("pulse")?.intervalMs, 120);
	assert.equal(getIndicator("spinner")?.frames?.length, 10);
	assert.equal(getIndicator("spinner")?.intervalMs, 80);
});

test("默认关闭，启用后应用初始模式、支持命令切换并清理", async () => {
	const h = harness();
	await registerEnabledFeatures(h.pi, h.ctx, {});
	await registerEnabledFeatures(h.pi, h.ctx, { "working-indicator": { enable: false } });
	assert.deepEqual(h.indicators, []);
	await registerEnabledFeatures(h.pi, h.ctx, { "working-indicator": { enable: true, mode: "pulse" } });
	assert.deepEqual(h.indicators, [getIndicator("pulse")]);
	await h.command("");
	assert.match(h.notices.at(-1)!, /pulse/);
	await h.command("none");
	assert.deepEqual(h.indicators.at(-1), { frames: [] });
	await h.command("invalid");
	assert.equal(h.indicators.length, 2);
	assert.match(h.notices.at(-1)!, /Usage:/);
	await h.command("reset");
	assert.equal(h.indicators.at(-1), undefined);
	await h.command("dot");
	await h.stop();
	assert.equal(h.indicators.at(-1), undefined);
	assert.deepEqual(h.statuses, []);
});

test("初始化、响应开始、模式切换和退出均不设置状态栏", async () => {
	const h = harness();
	await workingIndicator.register(h.pi, {}, h.ctx);
	await h.start();
	await h.command("pulse");
	await h.command("reset");
	await h.stop();
	assert.deepEqual(h.statuses, []);
});

test("启用后默认 spinner；错误模式不产生副作用", async () => {
	const h = harness();
	await workingIndicator.register(h.pi, {}, h.ctx);
	assert.deepEqual(h.indicators, [getIndicator("spinner")]);
	const invalid = harness();
	for (const mode of ["bad", false, null]) {
		assert.throws(() => workingIndicator.register(invalid.pi, { mode }, invalid.ctx), /working-indicator.mode/);
	}
	assert.deepEqual(invalid.indicators, []);
});

test("自定义动画间隔在初始化及命令切换时生效，静态和默认模式不受影响", async () => {
	const h = harness();
	await workingIndicator.register(h.pi, { mode: "pulse", intervalMs: 250 }, h.ctx);
	assert.equal(h.indicators.at(-1)?.intervalMs, 250);
	await h.command("spinner");
	assert.equal(h.indicators.at(-1)?.intervalMs, 250);
	await h.command("dot");
	assert.deepEqual(h.indicators.at(-1), getIndicator("dot"));
	await h.command("none");
	assert.deepEqual(h.indicators.at(-1), { frames: [] });
	await h.command("reset");
	assert.equal(h.indicators.at(-1), undefined);
	for (const intervalMs of [1, 2_147_483_647]) {
		const valid = harness();
		await workingIndicator.register(valid.pi, { intervalMs }, valid.ctx);
		assert.equal(valid.indicators.at(-1)?.intervalMs, intervalMs);
	}
});

test("无效动画间隔不产生副作用", () => {
	const h = harness();
	for (const intervalMs of [0, -1, 1.5, "80", null, false, NaN, Infinity, 2_147_483_648]) {
		assert.throws(() => workingIndicator.register(h.pi, { intervalMs }, h.ctx), /working-indicator.intervalMs/);
	}
	assert.deepEqual(h.indicators, []);
	assert.deepEqual(h.statuses, []);
});

test("主题颜色使用当前主题，下一轮响应时更新配色", async () => {
	const h = harness();
	h.setTheme("theme-one:");
	await workingIndicator.register(h.pi, { mode: "dot" }, h.ctx);
	assert.deepEqual(h.indicators.at(-1)?.frames, ["theme-one:●"]);
	h.setTheme("theme-two:");
	await h.start();
	assert.deepEqual(h.indicators.at(-1)?.frames, ["theme-two:●"]);
	await h.command("pulse");
	assert.ok(h.indicators.at(-1)?.frames?.every((frame) => frame.startsWith("theme-two:")));
	await h.command("reset");
	assert.equal(h.indicators.at(-1), undefined);
});

test("所有自定义模式均跟随主题，旧颜色配置不再影响行为", async () => {
	for (const mode of ["dot", "pulse", "spinner"] as const) {
		const h = harness();
		h.setTheme("accent:");
		await workingIndicator.register(h.pi, { mode, color: false }, h.ctx);
		assert.deepEqual(h.indicators.at(-1)?.frames,
			getIndicator(mode)?.frames?.map((frame) => `accent:${frame}`));
	}
});

test("非 TUI 和无 UI 不调用终端 API", async () => {
	for (const [mode, hasUI] of [["rpc", true], ["print", false], ["tui", false]] as const) {
		const h = harness(mode, hasUI);
		await workingIndicator.register(h.pi, {}, h.ctx);
		await h.command("dot");
		await h.stop();
		assert.deepEqual(h.indicators, []);
		assert.deepEqual(h.statuses, []);
		if (hasUI) assert.match(h.notices.at(-1)!, /only supported in TUI mode/);
		else assert.deepEqual(h.notices, []);
	}
});
