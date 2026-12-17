import { afterEach, describe, expect, it } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRunStats, type RunStatsMeta } from "../extensions/base/agent-stats.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeCwd(): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), "agent-stats-test-"));
	tempDirs.push(dir);
	return dir;
}

function statsDir(cwd: string): string {
	return path.join(cwd, ".pi", "agent-sessions", "stats");
}

function readStats(cwd: string): Array<Record<string, any>> {
	const dir = statsDir(cwd);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => JSON.parse(readFileSync(path.join(dir, name), "utf-8")));
}

function baseMeta(overrides: Partial<RunStatsMeta> = {}): RunStatsMeta {
	return {
		jobId: "job-1",
		runSeq: 1,
		kind: "agent",
		model: "fake/model",
		effort: "medium",
		tier: "low",
		source: "pilot",
		...overrides,
	};
}

describe("agent run stats", () => {
	it("writes one allowlisted summary per run and ignores repeated finish", () => {
		const cwd = makeCwd();
		const stats = createRunStats(cwd, baseMeta());
		stats.observe({
			type: "message_end",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "PRIVATE_ASSISTANT_TEXT sk-test-secret" },
					{ type: "toolCall", name: "bash", arguments: { command: "cat /home/alice/private.txt" } },
				],
				usage: {
					input: 100,
					output: 20,
					cacheRead: 5,
					cacheWrite: 3,
					totalTokens: 128,
					cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.002, total: 0.033 },
					secretExtra: "USAGE_SECRET",
				},
				errorMessage: "ERROR_SECRET /home/alice/private.txt",
			},
			extra: "EVENT_SECRET",
		});

		stats.finish("success", 1234, undefined, "runtime_budget exceeded at /home/alice/private.txt");
		stats.finish("error", 9999, 99, "user_kill");

		const dir = statsDir(cwd);
		const files = readdirSync(dir);
		expect(files).toHaveLength(1);
		expect(files[0]).toMatch(/^job-1\.agent\.run-1\.json$/);

		const raw = readFileSync(path.join(dir, files[0]), "utf-8");
		const summary = JSON.parse(raw);
		expect(summary).toMatchObject({
			version: 1,
			jobId: "job-1",
			runSeq: 1,
			kind: "agent",
			model: "fake/model",
			effort: "medium",
			tier: "low",
			source: "pilot",
			status: "success",
			elapsedMs: 1234,
			toolCount: 1,
			reason: "runtime_budget",
		});
		expect(summary.usage).toEqual({
			input: 100,
			output: 20,
			cacheRead: 5,
			cacheWrite: 3,
			totalTokens: 128,
			cost: {
				input: 0.01,
				output: 0.02,
				cacheRead: 0.001,
				cacheWrite: 0.002,
				total: 0.033,
			},
		});

		for (const forbidden of [
			"PRIVATE_ASSISTANT_TEXT",
			"sk-test-secret",
			"USAGE_SECRET",
			"ERROR_SECRET",
			"EVENT_SECRET",
			"/home/alice",
			cwd,
		]) {
			expect(raw).not.toContain(forbidden);
		}
		expect(readStats(cwd)).toHaveLength(1);
	});

	it("tracks only assistant message_end usage, dedupes repeated events, and keeps unknown fields null", () => {
		const cwd = makeCwd();
		const stats = createRunStats(cwd, baseMeta({ jobId: "job-2", runSeq: 2, kind: "task" }));
		const assistantEvent = {
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "PRIVATE_TEXT" }],
				usage: { input: 10, output: 4, cacheRead: 0 },
			},
		};

		stats.observe({
			type: "message_end",
			message: {
				role: "user",
				content: "PRIVATE_USER_NAME",
				usage: { input: 999, output: 999, totalTokens: 999, cost: { total: 9 } },
			},
		});
		stats.observe({
			type: "message_end",
			message: {
				role: "toolResult",
				content: "PRIVATE_TOOL",
				usage: { input: 888, output: 888, totalTokens: 888, cost: { total: 8 } },
			},
		});
		stats.observe({
			type: "message_update",
			message: {
				role: "assistant",
				usage: { input: 777, output: 777, totalTokens: 777, cost: { total: 7 } },
			},
		});
		stats.observe(assistantEvent);
		stats.observe(assistantEvent);
		stats.observe(JSON.parse(JSON.stringify(assistantEvent)));

		stats.finish("tool-only", 50, 0, "private token sk-live-secret");

		const [summary] = readStats(cwd);
		expect(summary.usage).toEqual({
			input: 10,
			output: 4,
			cacheRead: 0,
			cacheWrite: null,
			totalTokens: null,
			cost: {
				input: null,
				output: null,
				cacheRead: null,
				cacheWrite: null,
				total: null,
			},
		});
		expect(summary.reason).toBe("unknown");
		expect(summary.toolCount).toBe(0);
		const raw = readFileSync(path.join(statsDir(cwd), readdirSync(statsDir(cwd))[0]), "utf-8");
		expect(raw).not.toContain("PRIVATE_");
		expect(raw).not.toContain("sk-live-secret");
	});

	it("keeps missing usage as null and supports tool_execution_start fallback", () => {
		const cwd = makeCwd();
		const stats = createRunStats(cwd, baseMeta({ jobId: "job-3", model: undefined, effort: undefined, tier: undefined, source: undefined }));
		const started = {
			type: "tool_execution_start",
			toolCallId: "call-1",
			toolName: "bash",
			args: { command: "echo PRIVATE_ARG" },
		};
		stats.observe(started);
		stats.observe(started);
		stats.observe({ ...started, toolCallId: "call-2" });

		stats.finish("success", 75);

		const [summary] = readStats(cwd);
		expect(summary.toolCount).toBe(2);
		expect(summary.usage).toEqual({
			input: null,
			output: null,
			cacheRead: null,
			cacheWrite: null,
			totalTokens: null,
			cost: {
				input: null,
				output: null,
				cacheRead: null,
				cacheWrite: null,
				total: null,
			},
		});
		expect(summary.model).toBeUndefined();
		expect(summary.effort).toBeUndefined();
		expect(summary.tier).toBeUndefined();
		expect(summary.source).toBeUndefined();
	});

	it("maps reasons to fixed codes without persisting raw reason text", () => {
		const cwd = makeCwd();
		const cases: Array<[number, string, string | undefined, string | null]> = [
			[1, "error", "failed at /home/alice with sk-secret", "error"],
			[2, "timeout", "timed out waiting for /home/alice", "timeout"],
			[3, "cancelled", "cancelled by Alice sk-secret", "cancelled"],
			[4, "interrupted", "private details /home/alice sk-secret", "unknown"],
			[5, "success", undefined, null],
			[6, "error", "parent_shutdown", "parent_shutdown"],
		];
		for (const [runSeq, status, reason, expected] of cases) {
			const stats = createRunStats(cwd, baseMeta({ jobId: "job-4", runSeq, kind: "task" }));
			stats.finish(status as any, 10, 0, reason);
		}

		const summaries = readStats(cwd);
		expect(summaries).toHaveLength(cases.length);
		expect(summaries.map((item) => item.reason)).toEqual(cases.map((item) => item[3]));
		const raw = summaries.map((item) => JSON.stringify(item)).join("\n");
		expect(raw).not.toContain("/home/alice");
		expect(raw).not.toContain("sk-secret");
		expect(raw).not.toContain("Alice");
	});

	it("keeps separate run summaries and safe file names for unsafe job ids", () => {
		const cwd = makeCwd();
		createRunStats(cwd, baseMeta({ jobId: "../../escape/job", runSeq: 1 })).finish("success", 1);
		createRunStats(cwd, baseMeta({ jobId: "../../escape/job", runSeq: 2 })).finish("error", 2);

		const summaries = readStats(cwd);
		expect(summaries).toHaveLength(2);
		expect(summaries.map((item) => item.runSeq).sort()).toEqual([1, 2]);
		const files = readdirSync(statsDir(cwd));
		for (const file of files) {
			expect(file).not.toContain("..");
			expect(file).not.toContain("/");
			expect(file).not.toContain("\\");
		}
		expect(existsSync(path.join(cwd, "escape"))).toBeFalse();
	});

	it("never throws when stats cannot be written", () => {
		const blockedCwd = makeCwd();
		writeFileSync(path.join(blockedCwd, ".pi"), "file blocks stats dir");

		expect(() => {
			const stats = createRunStats(blockedCwd, baseMeta());
			stats.observe({ type: "message_end", message: { role: "assistant", usage: { input: 1 } } });
			stats.finish("error", 5, 0, "sk-secret");
			stats.finish("success", 6);
			stats.observe({ type: "message_end", message: { role: "assistant", usage: { input: 1 } } });
		}).not.toThrow();

		const invalid = createRunStats("", baseMeta());
		expect(() => {
			invalid.observe(null);
			invalid.finish("success", -1);
		}).not.toThrow();
	});
});
