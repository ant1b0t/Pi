import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import {
	BASE_TOOLS,
	TAGS,
	resolveTagsToTools,
	toolsNeedBaseAgents,
	toolsNeedBaseTools,
} from "../extensions/base/agent-tags.ts";
import {
	ALLOWED_TOOLS_ENV,
	buildAllowedToolsEnv,
	buildCapabilityRestrictionPrompt,
	withinParentTools,
} from "../extensions/base/allowed-tools.ts";
import {
	buildPiArgs,
	canonicalizeToolList,
	resolveExtensions,
	resolveToolsParam,
} from "../extensions/base/agent-runner.ts";
import capabilityGuard from "../extensions/base/capability-guard.ts";

const READ_ONLY_TOOLS = canonicalizeToolList(BASE_TOOLS);
const callerUrl = new URL("../extensions/base/base-agents.ts", import.meta.url).href;
const fakeCli = fileURLToPath(new URL("../extensions/base/agent-runner.ts", import.meta.url));

function argValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	return index >= 0 ? args[index + 1] : undefined;
}

function argValues(args: string[], flag: string): string[] {
	return args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
}

function toolSet(args: string[]): string[] {
	return (argValue(args, "--tools") ?? "").split(",").filter(Boolean);
}

let previousCliPath: string | undefined;
let previousAllowedTools: string | undefined;

beforeEach(() => {
	previousCliPath = process.env.PI_CLI_PATH;
	previousAllowedTools = process.env[ALLOWED_TOOLS_ENV];
	process.env.PI_CLI_PATH = fakeCli;
	delete process.env[ALLOWED_TOOLS_ENV];
});

afterEach(() => {
	if (previousCliPath === undefined) delete process.env.PI_CLI_PATH;
	else process.env.PI_CLI_PATH = previousCliPath;
	if (previousAllowedTools === undefined) delete process.env[ALLOWED_TOOLS_ENV];
	else process.env[ALLOWED_TOOLS_ENV] = previousAllowedTools;
});

describe("agent loadout defaults and tags", () => {
	it("defaults omitted, empty, or whitespace tags to read-only tools", () => {
		for (const tags of [undefined, "", "   ", []] as const) {
			const tools = resolveToolsParam(tags as any);
			expect(tools).toEqual(READ_ONLY_TOOLS);
			expect(new Set(tools)).toEqual(new Set(["read", "grep", "ls", "find", "glob"]));
			expect(tools).not.toContain("bash");
			expect(tools).not.toContain("edit");
			expect(tools).not.toContain("write");
		}
	});

	it("exposes an explicit Read tag with the same read-only loadout", () => {
		expect(TAGS.Read).toBeDefined();
		expect(TAGS.Read.tools).toEqual(expect.arrayContaining(["read", "grep", "ls", "find", "glob"]));
		expect(canonicalizeToolList(resolveTagsToTools("Read"))).toEqual(READ_ONLY_TOOLS);
		expect(resolveToolsParam("Read")).toEqual(READ_ONLY_TOOLS);
	});

	it("includes agent_cancel in Agents and resolves full tag loadouts", () => {
		expect(TAGS.Agents.tools).toContain("agent_cancel");
		expect(resolveTagsToTools("Agents")).toContain("agent_cancel");
		expect(toolsNeedBaseAgents(["agent_cancel"])).toBe(true);
		expect(toolsNeedBaseAgents(["Agents"])).toBe(false);

		const all = resolveToolsParam(["Wr", "Web", "Bash", "Agents", "Task", "UI"]);
		for (const tool of [
			"read", "grep", "find", "ls", "glob",
			"edit", "write", "apply_patch", "bash", "script_run",
			"web_fetch", "agent_spawn", "agent_join", "agent_result",
			"agent_continue", "agent_cancel", "agent_list",
			"task", "ask_user", "todo",
		]) {
			expect(all).toContain(tool);
		}
		expect(toolsNeedBaseTools(["glob"])).toBe(true);
		expect(toolsNeedBaseTools(["read"])).toBe(false);
	});
});

describe("subprocess isolation args", () => {
	it("loads only the guard and needed base extensions, preserving AGENTS.md", () => {
		const defaultTools = resolveToolsParam();
		const defaultExtensions = resolveExtensions(defaultTools, callerUrl);
		expect(defaultExtensions.map((p) => p.split("/").pop())).toEqual([
			"capability-guard.ts",
			"base-tools.ts",
		]);

		const agentTools = resolveToolsParam("Agents");
		const agentExtensions = resolveExtensions(agentTools, callerUrl);
		expect(agentExtensions.map((p) => p.split("/").pop())).toEqual([
			"capability-guard.ts",
			"base-tools.ts",
			"base-agents.ts",
		]);

		const cancelExtensions = resolveExtensions(["agent_cancel"], callerUrl);
		expect(cancelExtensions.map((p) => p.split("/").pop())).toEqual([
			"capability-guard.ts",
			"base-agents.ts",
		]);

		const args = buildPiArgs({
			task: "inspect",
			sessionFile: "/tmp/session.jsonl",
			toolList: defaultTools,
			extensions: defaultExtensions,
			cwd: "/tmp",
		});
		expect(args).toContain("--no-extensions");
		expect(args).toContain("--no-mcp");
		expect(args).toContain("--no-skills");
		expect(args).toContain("--no-prompt-templates");
		expect(args).not.toContain("--no-context-files");
		expect(args).not.toContain("-nc");
		expect(argValues(args, "-e")).toEqual(defaultExtensions);
	});

	it("passes full builtin and extension tool list to --tools", () => {
		const toolList = resolveToolsParam("Wr,Bash,Web,Agents,Task,UI");
		const extensions = resolveExtensions(toolList, callerUrl);
		const args = buildPiArgs({
			task: "work",
			sessionFile: "/tmp/session.jsonl",
			toolList,
			extensions,
			cwd: "/tmp",
		});

		expect(toolSet(args)).toEqual(expect.arrayContaining([
			"read", "grep", "find", "ls", "glob",
			"edit", "write", "apply_patch", "bash", "script_run",
			"web_fetch", "agent_spawn", "agent_cancel", "task", "todo",
		]));
		expect(toolSet(args)).toEqual(toolList);
		expect(args.filter((arg) => arg === "--no-extensions")).toHaveLength(1);
	});

	it("protects leading-dash prompts with -- and passes no context-file disable flag", () => {
		const args = buildPiArgs({
			task: "--help --tools bash",
			sessionFile: "/tmp/session.jsonl",
			toolList: resolveToolsParam(),
			extensions: resolveExtensions(resolveToolsParam(), callerUrl),
			cwd: "/tmp",
			skills: ["/tmp/skills/pdf-tools"],
		});

		expect(args.slice(-2)).toEqual(["--", "--help --tools bash"]);
		expect(args).not.toContain("--no-context-files");
		expect(args.indexOf("--no-skills")).toBeLessThan(args.indexOf("--skill"));
		expect(argValues(args, "--skill")).toEqual(["/tmp/skills/pdf-tools"]);
		expect(argValue(args, "--tools")).toBe(READ_ONLY_TOOLS.join(","));
	});

	it("writes the full narrow tool list to PI_AGENT_ALLOWED_TOOLS", () => {
		const toolList = resolveToolsParam("Agents,Task");
		expect(buildAllowedToolsEnv(toolList)).toEqual({
			[ALLOWED_TOOLS_ENV]: toolList.join(","),
		});
	});
});

describe("parent capability containment", () => {
	it("allows child tools only when PI_AGENT_ALLOWED_TOOLS is an unset or a superset", () => {
		delete process.env[ALLOWED_TOOLS_ENV];
		expect(withinParentTools(resolveToolsParam("Bash,Agents"))).toBe(true);

		process.env[ALLOWED_TOOLS_ENV] = READ_ONLY_TOOLS.join(",");
		expect(withinParentTools(resolveToolsParam())).toBe(true);
		expect(withinParentTools(resolveToolsParam("Read"))).toBe(true);
		expect(withinParentTools(resolveToolsParam("Bash"))).toBe(false);
		expect(withinParentTools(resolveToolsParam("Agents"))).toBe(false);
		expect(withinParentTools(resolveToolsParam("Task"))).toBe(false);
		expect(withinParentTools(["read", "agent_spawn"])).toBe(false);

		process.env[ALLOWED_TOOLS_ENV] = "read,grep,ls,find,glob,bash,script_run";
		expect(withinParentTools(resolveToolsParam("Bash"))).toBe(true);
		expect(withinParentTools(resolveToolsParam("Wr"))).toBe(false);
		expect(withinParentTools(resolveToolsParam("Task"))).toBe(false);
	});
});

describe("capability guard", () => {
	it("uses shortened restriction guidance without duplicate operational hints", () => {
		const prompt = buildCapabilityRestrictionPrompt(new Set(["read", "grep"]));
		expect(prompt).toContain("You have access only to: grep, read.");
		expect(prompt).not.toContain("Operational hints");
		expect(prompt).not.toContain("bundle independent lookups");
		expect(prompt).toContain("Final Delivery");
	});

	it("blocks disallowed tools and appends the restriction prompt", async () => {
		process.env[ALLOWED_TOOLS_ENV] = "read,grep";
		const handlers = new Map<string, Function>();
		const pi = {
			on(name: string, handler: Function) {
				handlers.set(name, handler);
			},
		};
		capabilityGuard(pi as any);

		let aborted = false;
		const ctx = { abort() { aborted = true; } };
		await handlers.get("session_start")?.({}, {});

		expect(await handlers.get("tool_call")?.({ toolName: "read" }, ctx)).toEqual({ block: false });
		const blocked = await handlers.get("tool_call")?.({ toolName: "bash" }, ctx);
		expect(blocked.block).toBe(true);
		expect(blocked.reason).toContain('Tool "bash" is not available');
		expect(aborted).toBe(true);

		const started = await handlers.get("before_agent_start")?.({ systemPrompt: "BASE" });
		expect(started.systemPrompt).toStartWith("BASE\n\n## Capability restriction");
		expect(started.systemPrompt).toContain("You have access only to: grep, read.");
	});
});
