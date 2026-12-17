import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { ExtensionContext } from '@mariozechner/pi-coding-agent';
import { BASE_TOOLS } from './agent-tags.ts';
import { withinParentTools } from './allowed-tools.ts';
import { currentModelString, isValidTier, resolveModelSelection, tierEntries, THINKING_LEVELS,
  type ModelSelection, type ModelTier, type ModelTiers, type ThinkingLevel } from './model-tiers.ts';
import { invalidArgument, unauthorized, type ToolContractError } from './tool-contract.ts';

const tiers = ['low', 'medium', 'high'] as const;
export const TIER_DESCRIPTION = 'Route preset: low, medium or high. Selects model and default effort.';
export const EFFORT_DESCRIPTION = 'Normally omit. Override reasoning only if supported by this model; never copy tier into effort.';
export type Route = ModelSelection & { model: string; source: string };
type Request = { model?: string; tier?: string; effort?: string };

// Stop at the repository boundary: a nested checkout must not inherit its parent's policy.
function projectFile(cwd: string) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (dir === homedir()) return;
    const file = join(dir, '.pi', 'model-tiers.json');
    if (existsSync(file)) return file;
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return;
  }
}

function readConfig(file?: string) {
  if (!file) return {};
  const value = JSON.parse(readFileSync(file, 'utf8'));
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid settings');
  return value;
}

/** Delegation is stricter than the legacy example loader: never substitute a broken route. */
export function loadRoutes(cwd: string, globalFile = join(homedir(), '.pi', 'model-tiers.json')) {
  const pinned = process.env.PI_DEV_TIERS;
  const project = readConfig(pinned || projectFile(cwd));
  const inherit = !pinned && tiers.some(t => !(t in project));
  const global = inherit && existsSync(globalFile) ? readConfig(globalFile) : {};
  const config = { ...global, ...project };
  const source = (tier?: ModelTier) => pinned ? 'pilot' : tier && !(tier in project) ? 'global' : 'project';
  if (!Object.keys(config).length && !pinned) return { config: null, source };
  if (!tiers.every(t => isValidTier(config[t]))) throw new Error('Invalid tier');
  const advisor: unknown = config.advisor;
  if (advisor !== undefined && (!isValidTier(advisor) || typeof advisor === 'string' || Array.isArray(advisor))) throw new Error('Invalid advisor');
  if (pinned && !config.advisor) throw new Error('Missing pilot advisor');
  if (config.additionalModels !== undefined && (!Array.isArray(config.additionalModels) || !config.additionalModels.every((m: unknown) => typeof m === 'string'))) throw new Error('Invalid additional models');
  return { config: config as ModelTiers, source };
}

export function accessFailure(message: string): boolean {
  return /\b(?:401|402|403|SUBSCRIPTION_REQUIRED|insufficient_quota|invalid_api_key)\b/i.test(message);
}

// Scope failures to this Pi session, not to the configured provider globally.
const denied = new WeakMap<object, Set<string>>();
function blocked(ctx: ExtensionContext) {
  const key = ctx.sessionManager ?? ctx;
  if (!denied.has(key)) denied.set(key, new Set());
  return denied.get(key)!;
}
export function blockRoute(ctx: ExtensionContext, model: string) { blocked(ctx).add(model); }
export function resetRoutes(ctx: ExtensionContext) { blocked(ctx).clear(); }

export async function planRoute(ctx: ExtensionContext, request: Request, tools: string[], previous?: Route): Promise<Route | ToolContractError> {
  if (!withinParentTools(tools)) return unauthorized('Child tools exceed parent permissions.', 'Reduce tool scope.');
  const tier = request.tier as ModelTier | undefined;
  const effort = request.effort as ThinkingLevel | undefined;
  if (tier !== undefined && !tiers.includes(tier)) return invalidArgument('Invalid tier.', 'Use low, medium or high.');
  if (effort !== undefined && !THINKING_LEVELS.includes(effort)) return invalidArgument('Invalid effort.', 'Use a supported thinking level.');
  if (!process.env.PI_DEV_TIERS && ctx.isProjectTrusted?.() === false) return unauthorized('Untrusted project routes.', 'Review the project before delegating.');
  let settings;
  try { settings = loadRoutes(ctx.cwd); }
  catch { return invalidArgument('Invalid model-tiers.json. No fallback.', 'Check the project or pilot configuration.'); }
  const { config, source } = settings;
  if (tier && !config) return invalidArgument('No tier configuration.', 'Configure model-tiers.json.');
  const explicit = request.model === 'advisor' ? config?.advisor?.model : request.model;
  if (request.model !== undefined && !explicit) return invalidArgument('Missing model or advisor config.', 'Select a configured route.');
  const selection = previous && !tier && !explicit ? { ...previous, thinkingLevel: effort ?? previous.thinkingLevel }
    : resolveModelSelection({ model: explicit, tier, effort, tiers: config, fallback: currentModelString(ctx.model) });
  const { model } = selection;
  if (!model || !/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(model)) return invalidArgument('Expected exact provider/model.', 'Check model configuration.');
  const advisor = config?.advisor;
  const isAdvisor = model === advisor?.model;
  if (advisor && !isAdvisor && !config?.additionalModels?.includes(model) && !tiers.some(t => tierEntries(config![t]).some(entry => entry.model === model))) {
    return unauthorized('Model not in delegation policy.', 'Use a configured tier.');
  }
  if (blocked(ctx).has(model)) return unauthorized(`Access failed for ${model}. No retry or fallback.`, 'Check access and run /routes-reset.');
  let level = isAdvisor ? advisor.effort ?? 'xhigh' : selection.thinkingLevel;
  if (ctx.modelRegistry) {
    const slash = model.indexOf('/');
    const entry = ctx.modelRegistry.find(model.slice(0, slash), model.slice(slash + 1));
    if (!entry || currentModelString(entry) !== model) return invalidArgument(`Unknown model ${model}. No fallback.`, 'Check the local catalog.');
    const { getSupportedThinkingLevels } = await import('@earendil-works/pi-ai');
    const levels = getSupportedThinkingLevels(entry);
    // An inherited 'off' is not available on every reasoning-only model.
    if (!effort && !tier && !previous && !isAdvisor && level === 'off' && !levels.includes('off')) level = levels[0];
    if (!levels.includes(level)) {
      const hint = effort ? 'Omit effort to keep the route default, or select a supported level.' : 'Check the configured effort.';
      return invalidArgument(`Unsupported effort ${level} for ${model}. Supported: ${levels.join(', ')}. ${hint}`, hint);
    }
  }
  if (isAdvisor) {
    if (tools.some(t => !BASE_TOOLS.includes(t)) || (effort && effort !== level)) return unauthorized('Advisor requires read-only tools and its configured effort.', 'Use Read and omit effort.');
    if (!ctx.hasUI || !ctx.ui.confirm || await ctx.ui.confirm('Дополнительная экспертиза', `Разрешить один запуск ${model} (${level}) только для чтения?`) !== true) {
      return unauthorized('Advisor not approved.', 'Do not retry without explicit user approval.');
    }
  }
  return { model, thinkingLevel: level, tier: selection.tier, source: isAdvisor ? 'advisor' : previous && !tier && !explicit ? previous.source : explicit ? 'explicit' : tier ? source(tier) : 'parent' };
}
