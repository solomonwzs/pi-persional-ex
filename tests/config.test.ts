import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, parseConfig } from "../extensions/pi-persional-ex/config.ts";
import type { ExtensionConfig } from "../extensions/pi-persional-ex/config.ts";
import { registerEnabledFeatures } from "../extensions/pi-persional-ex/features.ts";
import type { FeatureDefinition } from "../extensions/pi-persional-ex/features.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const pi = {} as ExtensionAPI;
const ctx = {} as ExtensionContext;

test("默认关闭；只有明确 enable: true 才加载和注册对应子功能", async () => {
	const calls: string[] = [];
	const definitions: FeatureDefinition[] = ["hello", "other"].map((name) => ({
		name,
		async load() {
			calls.push(`load:${name}`);
			return { default: { name, register() { calls.push(`register:${name}`); } } };
		},
	}));
	const disabledConfigs: ExtensionConfig[] = [{}, { hello: {} }, { hello: { enable: false } }];
	for (const config of disabledConfigs) {
		await registerEnabledFeatures(pi, ctx, config, definitions);
	}
	assert.deepEqual(calls, []);
	await registerEnabledFeatures(pi, ctx, { hello: { enable: true } }, definitions);
	assert.deepEqual(calls, ["load:hello", "register:hello"]);
});

test("严格校验配置形状及 enable 类型", () => {
	for (const value of [null, [], true, { hello: true }, { hello: { enable: "true" } }]) {
		assert.throws(() => parseConfig(value));
	}
	assert.deepEqual(parseConfig({ hello: { enable: false, extra: 1 } }), { hello: { enable: false, extra: 1 } });
});

test("配置路径、优先级、字段合并、信任隔离和错误处理", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persional-ex-"));
	try {
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		await mkdir(agentDir);
		await mkdir(join(cwd, ".pi"), { recursive: true });
		const locations = { agentDir, cwd, configDirName: ".pi", projectTrusted: false };
		assert.deepEqual(await loadConfig(locations), {});
		await writeFile(join(cwd, "pi-persional-ex.example.json"), '{"hello":{"enable":true}}');
		assert.deepEqual(await loadConfig({ ...locations, projectTrusted: true }), {});
		await writeFile(join(agentDir, "pi-persional-ex.json"), '{"hello":{"enable":true,"extra":1}}');
		await writeFile(join(cwd, "pi-persional-ex.json"), '{"hello":{"enable":false}}');
		assert.deepEqual(await loadConfig(locations), { hello: { enable: true, extra: 1 } });
		assert.deepEqual(await loadConfig({ ...locations, projectTrusted: true }), { hello: { enable: false, extra: 1 } });
		await writeFile(join(cwd, ".pi", "pi-persional-ex.json"), '{"hello":{"enable":true}}');
		assert.deepEqual(await loadConfig({ ...locations, projectTrusted: true }), { hello: { enable: true, extra: 1 } });
		await writeFile(join(cwd, ".pi", "pi-persional-ex.json"), 'invalid');
		await assert.rejects(loadConfig({ ...locations, projectTrusted: true }), /配置错误.*pi-persional-ex.json/);
		assert.deepEqual(await loadConfig(locations), { hello: { enable: true, extra: 1 } });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
