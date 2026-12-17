import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface RunStatsMeta {
	jobId: string;
	runSeq: number;
	kind: "agent" | "task";
	model?: string;
	effort?: string;
	tier?: string;
	source?: string;
}

type Status = "success" | "error" | "tool-only" | "interrupted" | "cancelled" | "timeout";
const reasons = ["access_denied", "spawn_error", "runtime_budget", "user_kill", "agent_cancel", "parent_shutdown", "timeout", "cancelled", "error", "tool_only", "success"];
function reasonCode(reason?: string) {
	if (!reason) return null;
	if (reasons.includes(reason)) return reason;
	if (/^runtime_budget\b/.test(reason)) return "runtime_budget";
	if (/^failed\b/.test(reason)) return "error";
	if (/^timed out\b/.test(reason)) return "timeout";
	if (/^cancelled\b/.test(reason)) return "cancelled";
	return "unknown";
}

const tokenFields = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
const costFields = ["input", "output", "cacheRead", "cacheWrite", "total"];
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Only numeric projections are accumulated. No transcript or completion envelope in stats. */
export function createRunStats(cwd: string, meta: RunStatsMeta) {
	const totals = new Map<string, number | null>();
	const seen = new Set<string>();
	let calls = 0, starts = 0, finished = false;
	function add(key: string, value: unknown) {
		const previous = totals.get(key);
		totals.set(key, valid(value) && previous !== null ? (previous ?? 0) + value : null);
	}
	function fields(keys: string[], prefix = "") {
		return Object.fromEntries(keys.map(k => [k, totals.get(prefix + k) ?? null]));
	}
	return {
		observe(event: any) {
			if (finished) return;
			if (event?.type === "tool_execution_start") {
				const id = event.toolCallId;
				if (id && seen.has(`tool:${id}`)) return;
				if (id) seen.add(`tool:${id}`);
				starts++;
				return;
			}
			const msg = event?.message;
			if (event?.type !== "message_end" || msg?.role !== "assistant") return;
			const key = msg.id ? `msg:${msg.id}` : hash(JSON.stringify(msg));
			if (seen.has(key)) return;
			seen.add(key);
			if (Array.isArray(msg.content)) calls += msg.content.filter((part: any) => part?.type === "toolCall").length;
			for (const name of tokenFields) add(name, msg.usage?.[name]);
			for (const name of costFields) add(`cost.${name}`, msg.usage?.cost?.[name]);
		},
		finish(status: Status, elapsedMs: number, toolCount?: number, reason?: string) {
			if (!cwd || finished) return;
			finished = true;
			try {
				const {kind, runSeq, model, effort, tier, source} = meta;
				const jobId = /^[a-zA-Z0-9_-]{1,64}$/.test(meta.jobId) ? meta.jobId : hash(meta.jobId);
				const summary = {
					version: 1, jobId, runSeq, kind, status, finishedAt: new Date().toISOString(),
					model: model && /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(model) ? model : undefined,
					effort, tier, source, reason: reasonCode(reason), elapsedMs: Math.max(0, elapsedMs),
					toolCount: toolCount ?? Math.max(starts, calls),
					usage: { ...fields(tokenFields), cost: fields(costFields, "cost.") },
				};
				const dir = join(cwd, ".pi", "agent-sessions", "stats");
				mkdirSync(dir, {recursive: true, mode: 0o700});
				writeFileSync(join(dir, `${jobId}.${kind}.run-${runSeq}.json`), JSON.stringify(summary) + "\n", {flag: "wx", mode: 0o600});
			} catch { /* Stats are optional; never interfere with a run or overwrite a prior attempt. */ }
		},
	};
}
export type RunStats = ReturnType<typeof createRunStats>;
