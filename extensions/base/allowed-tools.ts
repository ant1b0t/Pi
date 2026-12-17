import { getKnownToolNames } from "./agent-tags.ts";

export const ALLOWED_TOOLS_ENV = "PI_AGENT_ALLOWED_TOOLS";

const KNOWN_TOOL_NAMES = new Set<string>(getKnownToolNames());

export function isValidToolName(name: string): boolean {
	return KNOWN_TOOL_NAMES.has(name) || /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name);
}

export function parseAllowedToolsEnv(raw?: string | null): Set<string> {
	if (!raw || !raw.trim()) return new Set<string>();
	return new Set(
		raw
			.split(",")
			.map((t) => t.trim())
			.filter(Boolean)
			.filter((t) => isValidToolName(t)),
	);
}

export function buildAllowedToolsEnv(toolList: string[]): Record<string, string> {
	return { [ALLOWED_TOOLS_ENV]: toolList.join(",") };
}

export function withinParentTools(tools: string[]): boolean {
	const parentTools = parseAllowedToolsEnv(process.env[ALLOWED_TOOLS_ENV]);
	if (parentTools.size === 0) return true;
	return tools.every((tool) => parentTools.has(tool.trim()));
}

export function buildCapabilityRestrictionPrompt(allowedTools: Set<string>): string {
	const sortedTools = [...allowedTools].sort();
	const lines: string[] = [
		"## Capability restriction",
		`You have access only to: ${sortedTools.join(", ")}. Do not attempt to use other tools.`,
		"",
		"## Sub-agent Protocol (Final Delivery)",
		"Return a short result, evidence and unresolved issues. For long work, before another tool call you may write one line: CHECKPOINT: finding, evidence, remaining work.",
		"",
	];
	return lines.join("\n");
}

export function buildCapabilityRestrictionReason(toolName: string, allowedTools: Set<string>): string {
	const list = [...allowedTools].sort().join(", ");
	return `Tool "${toolName}" is not available in this agent. Available: ${list}. Do not retry.`;
}
