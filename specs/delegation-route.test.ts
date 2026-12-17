import { afterEach, expect, it, mock } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRoutes, planRoute, blockRoute, resetRoutes } from '../extensions/base/delegation-route.ts';

mock.module('@earendil-works/pi-ai', () => ({ getSupportedThinkingLevels: () => ['low','high','max','xhigh'] }));
const original = process.env.PI_DEV_TIERS;
let root: string;
function setup() {
  root = mkdtempSync(join(tmpdir(), 'pi-routes-'));
  mkdirSync(join(root, '.pi'));
  const file = join(root, '.pi', 'model-tiers.json');
  writeFileSync(file, JSON.stringify({ low: { model: 'p/flash', effort: 'low' }, medium: { model:'p/flash', effort:'high' }, high:'p/sol', advisor: { model:'p/consult', effort:'xhigh' } }));
  process.env.PI_DEV_TIERS = file;
  return { cwd: root, model: {provider:'p', id:'consult'}, hasUI: false, ui: {confirm: async () => false}, modelRegistry: {find: (provider:string,id:string) => ({provider,id})} } as any;
}
afterEach(() => {
  if (original === undefined) delete process.env.PI_DEV_TIERS;
  else process.env.PI_DEV_TIERS = original;
  rmSync(root, {recursive:true,force:true});
});
it('uses exact pilot routes, no fuzzy matching or implicit substitution', async () => {
  const ctx=setup();
  for (const [tier,model,thinkingLevel] of [['low','p/flash','low'],['medium','p/flash','high'],['high','p/sol','high']]) {
    expect(await planRoute(ctx,{tier},['read'])).toEqual({tier,model,thinkingLevel,source:'pilot'});
  }
  expect(await planRoute(ctx,{tier:'medium',effort:'max'},['read'])).toMatchObject({model:'p/flash',thinkingLevel:'max'});
  for (const req of [{model:'consult'}, {model:'p/consult:low'}, {tier:'expert'}, {tier:'medium',effort:'medium'}, {model:'other/sol'}]) {
    expect(await planRoute(ctx,req,['read'])).toBeInstanceOf(Error);
  }
  const unsupported = await planRoute(ctx,{tier:'medium',effort:'medium'},['read']);
  if (!(unsupported instanceof Error)) throw new Error('Unsupported override accepted');
  expect(unsupported.message).toContain('Supported: low, high, max, xhigh');
  expect(unsupported.message).toContain('Omit effort');
  ctx.modelRegistry.find=()=>undefined;
  expect(await planRoute(ctx,{tier:'medium'},['read'])).toBeInstanceOf(Error);
});
it('requires fresh confirmation on advisor direct, inherited and resumed requests; no shell', async () => {
  const ctx=setup();
  expect(await planRoute(ctx,{},['read'])).toBeInstanceOf(Error);
  ctx.hasUI=true;
  expect(await planRoute(ctx,{model:'p/consult'},['read'])).toBeInstanceOf(Error);
  let approvals=0;
  ctx.ui.confirm=async()=>{approvals++;return true};
  const route=await planRoute(ctx,{model:'advisor'},['read']);
  if (route instanceof Error) throw route;
  expect(route.thinkingLevel).toBe('xhigh');
  expect(await planRoute(ctx,{},['read'],route)).toEqual(route);
  expect(await planRoute(ctx,{model:'p/consult'},['bash'])).toBeInstanceOf(Error);
  expect(approvals).toBe(2);
});
it('inherits missing tiers across subfolders but fails closed on broken overrides', () => {
  const ctx=setup();delete process.env.PI_DEV_TIERS;
  const globalFile=join(root,'global.json');
  writeFileSync(globalFile, JSON.stringify({low:'p/low',medium:'p/mid',high:'p/high'}));
  const file=join(root,'.pi','model-tiers.json');
  writeFileSync(file, JSON.stringify({medium:'p/override'}));
  const map=loadRoutes(join(ctx.cwd,'src','dir'),globalFile);
  expect(map.config).toEqual({low:'p/low',medium:'p/override',high:'p/high'});
  expect(map.source('low')).toBe('global');expect(map.source('medium')).toBe('project');
  writeFileSync(file,'{');expect(()=>loadRoutes(ctx.cwd,globalFile)).toThrow();
});
it('does not retry a blocked route or silently change providers',async()=>{
  const ctx=setup();blockRoute(ctx,'p/flash');
  expect(await planRoute(ctx,{tier:'medium'},['read'])).toBeInstanceOf(Error);
  resetRoutes(ctx);
  expect(await planRoute(ctx,{tier:'medium'},['read'])).toMatchObject({model:'p/flash'});
});
