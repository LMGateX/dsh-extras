import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Distribution, FeaturePlugin } from '../../src/types.ts';
import { createRuntime, runTurn, llm } from '../modules/retry/runtime.ts';
import { loadHost, loaderFixture, response, until } from '../integration/loader-harness.ts';

const root = resolve(import.meta.dirname, '../..');
const artifacts = resolve(process.env.DSH_EXTRAS_ARTIFACT_DIR ?? join(root, 'artifacts'));
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const unpack = promisify(execFile);

for (const [packageName, mode, expected] of [['dsh-extras', 'fixed', 'high'], ['dsh-extras-compact-context', 'inherit', 'low'], ['dsh-extras-model-policy', 'fixed', 'high']] as const)
test('packed ' + packageName + ' policy changes native summary effort with agent tools disabled', { timeout: 20000 }, async t => {
  const temp = await mkdtemp(join(root, '.sandbox-packed-reasoning-'));
  t.after(async () => {
    assert.equal(dirname(temp), root); assert.ok(basename(temp).startsWith('.sandbox-packed-reasoning-'));
    await rm(temp, { recursive: true, force: true });
  });
  await unpack('tar', ['-xzf', join(artifacts, packageName + '-' + version + '.tgz'), '-C', temp]);
  const entry = await import(pathToFileURL(join(temp, 'package/lib/index.js')).href) as FeaturePlugin;
  const runtime = await createRuntime({ product: false, retry: false }); t.after(() => runtime.dispose());
  const ctx = runtime.ctx;
  await ctx.plugin((await loadHost('dsh-storage')).default).await();
  await ctx.plugin(await loadHost('dsh-storage-json'), {root:join(temp,'canonical-policy')}).await();
  await ctx.plugin(await loadHost('dsh-storage-domain'), {backend:'json'}).await();
  const calls: any[] = [];
  const summaryEnvelopes: any[] = [];
  ctx.on('llm/stream', (options: any, next: () => unknown) => {
    if (options.purpose === 'compaction') summaryEnvelopes.push(options);
    return next();
  });
  class PackedAdapter extends llm.LlmAdapter {
    async resolveModel(provider: string, model: string) {
      return { provider, id: model, name: model, context: { contextWindow: 1000000 }, defaultMaxTokens: 100,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } };
    }
    async *stream(options: any) {
      calls.push(options);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'Synthetic packed acceptance summary.' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Synthetic packed acceptance summary.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['packed-policy-route'], new PackedAdapter());
  await ctx.plugin((await loadHost('dsh-token-meter')).default).await();
  // Basic now inherits on the same route. A different model makes Extras inheritance observable.
  const summaryModel = mode === 'inherit' ? 'packed-summary' : 'packed-model';
  await ctx.plugin((await loadHost('dsh-compaction-basic')).default, { auto: false, quoteTokens: 0, headroomTokens: 0, maxTokens: 100, minSummaryTokens: 100,
    summarizationProvider: 'packed-policy-route', summarizationModel: summaryModel }).await();
  const moduleId = packageName === 'dsh-extras-model-policy' ? 'model-policy' : 'compact-context';
  const policy = {enabled:true,rules:[mode === 'fixed' ? {scope:'all',mode,effort:'high'} : {scope:'all',mode}]};
  const d: Distribution = { name: packageName, moduleIds: [moduleId], modulePlugins: {} };
  const f = await loaderFixture(t, d, { modules: {
    ...(moduleId === 'compact-context' ? {'compact-context':{enabled:true,compactTool:false,compactionReasoning:policy},'model-policy':{enabled:false}} : {'model-policy':{enabled:true,compactionReasoning:policy}}),
    retry: { enabled: false }, chime: { enabled: false }, goalWait: { enabled: false },
  }, migration: { auto: false } }, ctx, [], entry);
  await f.ready();
  await until(() => f.status(), value => value.modules[moduleId]?.capabilities?.compactionReasoning?.phase === 'active','initial packed participation admission');
  const route = f.routes.get('/extras/' + packageName + '/shared-compaction');
  assert.ok(route, 'actual packed selected module mounts canonical management even before effects');
  const beforePolicy = response();
  await route.handler({method:'GET',headers:{host:f.host,cookie:f.ownerCookie}},beforePolicy);
  assert.equal(beforePolicy.code,200);
  const snapshot = JSON.parse(beforePolicy.body);
  const savedPolicy = response();
  const req = {method:'PUT',headers:{host:f.host,cookie:f.ownerCookie},async *[Symbol.asyncIterator](){yield JSON.stringify({expectedRevision:snapshot.revision,defaults:policy,workspaceOverrides:{}});}};
  await route.handler(req,savedPolicy);
  assert.equal(savedPolicy.code,200);
  await until(() => f.status(), value => value.modules[moduleId]?.capabilities?.compactionReasoning?.phase === 'active','packed canonical compaction executor');
  const handle = await ctx.agents.create({ sessionId: 'packed-synthetic-session', agentOptions: { provider: 'packed-policy-route', model: 'packed-model', reasoningEffort: 'low' } });
  t.after(() => handle.dispose());
  assert.equal(ctx.tools.get('compact_context', handle.agent), undefined);
  await runTurn(handle, 'Synthetic old packed history. '.repeat(1000));
  await runTurn(handle, 'Synthetic newer packed history. '.repeat(1000));
  assert.deepEqual(calls.map(call => call.reasoningEffort), ['low', 'low']);
  const before = handle.agent.session.surface.replaceGeneration;
  const signal = new AbortController().signal;
  const result = await ctx.get('compaction').compactNow(handle.agent, signal);
  assert.ok(result);
  assert.ok(handle.agent.session.surface.replaceGeneration > before);
  const summaries = calls.filter(call => call.purpose === 'compaction');
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].model, summaryModel);
  assert.equal(summaries[0].reasoningEffort, expected);
  assert.equal(summaryEnvelopes.length, 1);
  assert.equal(summaries[0].signal, summaryEnvelopes[0].signal, 'preserve the native stream envelope signal; the engine may already compose cancellation');
  assert.equal(calls.length, 3, 'native policy introduces no extra provider dispatch');
});
