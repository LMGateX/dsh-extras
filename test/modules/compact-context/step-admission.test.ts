/** Exact 0.4.0-alpha.2 step declarations and prompt assembly with offline adapters. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import * as compactContext from '../../../src/modules/compact-context/index.ts';
import { createRuntime } from '../retry/runtime.ts';
import { loadHost } from '../../integration/loader-harness.ts';

for (const mode of ['native', 'ptc']) test(`guidance follows the exact 0.4.0-alpha.2 ${mode} step and live scope`, async t => {
  const runtime = await createRuntime({ product: false, retry: false });
  t.after(() => runtime.dispose());
  const ctx = runtime.ctx;
  await ctx.plugin((await loadHost('dsh-token-meter')).default).await();
  const feature = ctx.plugin(compactContext, { guidance: true });
  await feature.await();
  const one = await runtime.createAgent({ sessionId: 'step-one' });
  const two = await runtime.createAgent({ sessionId: 'step-two', route: 'step-two-route' });
  if (mode === 'ptc') {
    const { PtcToolRegistry } = await loadHost('dsh-tool-registry-ptc');
    ctx.reflect.provide('ptcRuntime', { language: 'typescript', programFormat: 'scoped-repl', retainsState: true });
    // The stock PTC root exposes only run_code through ctx.tools; bindings are separate.
    const root = new PtcToolRegistry(one.agent.ctx, { name: 'run_code' });
    root.mountRoot();
    assert.deepEqual(ctx.tools.getAll(one.agent).map((d: {name: string}) => d.name), ['run_code']);
  }
  const capture = () => ToolStep.capture(ctx.tools, one.agent);
  const guidance = async (agent: any, toolStep?: ToolStep) => (await ctx.systemPrompt.assemble({ agent, scope: agent, toolStep }))
    .sections.find((s: {name: string}) => s.name === 'tool-compact-context:guidance')?.text ?? '';
  const first = capture();
  assert.match(await guidance(one.agent, first), /Context management/);
  assert.equal(await guidance(two.agent, first), '', 'a declaration cannot be borrowed by another Agent');
  const unscoped = await ctx.systemPrompt.assemble({ agent: one.agent, toolStep: first });
  assert.equal(unscoped.sections.find((s: {name: string}) => s.name === 'tool-compact-context:guidance')?.text ?? '', '',
    'the Agent field does not supply a missing native declaration scope');
  const lookalike = { agent: one.agent, declarations: first.declarations, declares: () => true } as unknown as ToolStep;
  assert.equal(await guidance(one.agent, lookalike), '', 'a structural lookalike cannot prove native declaration identity');
  const allow = one.agent.ctx.tools.restrict({ deny: ['compact_context'] });
  const second = capture();
  assert.equal(await guidance(one.agent, first), '', 'a previously declared tool was withdrawn');
  assert.equal(await guidance(one.agent, second), '');
  allow();
  assert.equal(await guidance(one.agent, second), '', 'tools added after capture are not advertised for that step');
  assert.match(await guidance(one.agent, capture()), /Context management/);
  assert.match(await guidance(two.agent), /Context management/);
  await feature.dispose();
  assert.equal(await guidance(one.agent, first), '');
});

test('Extras guidance does not choose the stock PTC SDK snapshot', async t => {
  const runtime = await createRuntime({ product: false, retry: false });
  t.after(() => runtime.dispose());
  const ctx = runtime.ctx;
  ctx.reflect.provide('ptcRuntime', { language: 'typescript', programFormat: 'scoped-repl', retainsState: true });
  await ctx.plugin((await loadHost('dsh-token-meter')).default).await();
  await ctx.plugin(compactContext, { guidance: true }).await();
  const { agent } = await runtime.createAgent({ sessionId: 'ptc-native-snapshot-owner' });
  const { PtcToolRegistry } = await loadHost('dsh-tool-registry-ptc');
  const root = new PtcToolRegistry(agent.ctx, { name: 'run_code' });
  agent.ctx.tools.setRoot(root); // Native SDK is rendered explicitly below.
  const toolStep = ToolStep.capture(ctx.tools, agent);
  const pinned = Object.getOwnPropertyDescriptor(root, 'stepBindings')!.value as WeakMap<ToolStep, ReadonlyMap<string, unknown>>;
  const guidance = async () => (await ctx.systemPrompt.assemble({ agent, scope: agent, toolStep }))
    .sections.find((s: {name: string}) => s.name === 'tool-compact-context:guidance')?.text ?? '';
  assert.equal(await guidance(), '', 'a step-backed PTC guide needs a native snapshot');
  assert.equal(pinned.has(toolStep), false, 'Extras must not populate the native snapshot');
  const preview = await ctx.systemPrompt.assemble({ agent, scope: agent });
  assert.match(preview.sections.find((row: {name: string}) => row.name === 'tool-compact-context:guidance')?.text ?? '', /Context management/,
    'preview without a step uses live bindings without pinning');
  const withdraw = agent.ctx.tools.restrict({ deny: ['compact_context'] });
  assert.doesNotMatch(root.renderSdk(toolStep), /\bcompact_context\b/, 'the native first read decides the SDK');
  const captured = pinned.get(toolStep);
  assert.ok(captured);
  withdraw();
  assert.equal(await guidance(), '', 'a later live binding does not enter the existing native snapshot');
  assert.equal(pinned.get(toolStep), captured, 'Extras leaves the native snapshot unchanged');
});

test('late PTC guidance follows the native SDK and only fills its own placeholder', async t => {
  const runtime = await createRuntime({ product: false, retry: false });
  t.after(() => runtime.dispose());
  const ctx = runtime.ctx;
  ctx.reflect.provide('ptcRuntime', { language: 'typescript', programFormat: 'scoped-repl', retainsState: true });
  await ctx.plugin((await loadHost('dsh-token-meter')).default).await();
  await ctx.plugin(compactContext, { guidance: true, pressureContext: true }).await();
  const { agent } = await runtime.createAgent({ sessionId: 'ptc-owned-prompt-section' });
  // Keep the pressure reading deterministic; only its admission is under test.
  const read = ctx.sessionProjections.getProjections.bind(ctx.sessionProjections);
  ctx.sessionProjections.getProjections = (session: {seq: number}, keys: string[]) =>
    keys?.length === 1 && keys[0] === 'contextPressure' ? {
      asOfSeq: session.seq - 1, meta: { contextPressure: { registered: true, error: false, seq: session.seq - 1 } },
      values: { contextPressure: { projectedTokens: 900, contextWindow: 1000 } },
    } : read(session, keys);
  const { PtcToolRegistry } = await loadHost('dsh-tool-registry-ptc');
  const root = new PtcToolRegistry(agent.ctx, { name: 'run_code' });
  root.mountRoot();
  const capture = () => ToolStep.capture(ctx.tools, agent);
  const assembly = (toolStep: ToolStep) => ctx.systemPrompt.assemble({ agent, scope: agent, toolStep });
  const get = (prompt: {sections: {name: string; text: string}[]}, name: string) => prompt.sections.find(row => row.name === name)?.text ?? '';
  const guide = 'tool-compact-context:guidance';
  const pressure = (prompt: {contexts: {name: string; text: string}[]}) =>
    prompt.contexts.find(row => row.name === 'tool-compact-context:pressure')?.text ?? '';
  const step = capture();
  const pinned = Object.getOwnPropertyDescriptor(root, 'stepBindings')!.value as WeakMap<ToolStep, unknown>;
  let release: (() => void) | undefined;
  const stop = agent.ctx.systemPrompt.section({
    name: 'test:intervene-before-native-sdk', order: 1000, text: () => {
      assert.equal(pinned.has(step), false, 'the earlier Extras section did not pin');
      release = agent.ctx.tools.restrict({ deny: ['compact_context'] });
      return '';
    },
  });
  const withdrawn = await assembly(step);
  stop();
  release?.();
  assert.equal(get(withdrawn, guide), '', 'no stale early guidance when SDK capture excludes the binding');
  assert.equal(pressure(withdrawn), '', 'the pressure hint follows the same native capture');
  assert.doesNotMatch(get(withdrawn, 'tools:sdk'), /\bcompact_context\b/);
  assert.equal(get(await assembly(step), guide), '', 'the pinned native refusal survives later restoration');

  const supported = await assembly(capture());
  assert.match(get(supported, guide), /Context management/);
  assert.match(pressure(supported), /Estimated context use: ~90%/);
  assert.match(get(supported, 'tools:sdk'), /\bcompact_context\b/);
  assert.ok(supported.sections.findIndex((row: {name: string}) => row.name === guide)
    < supported.sections.findIndex((row: {name: string}) => row.name === 'tools:sdk'), 'canonical guidance ordering is preserved');

  const foreign = agent.ctx.systemPrompt.section({ name: guide, order: 850, interpolate: false, text: '' });
  assert.equal(get(await assembly(capture()), guide), '', 'a same-name foreign section is not filled');
  foreign();
  const complete = agent.ctx.systemPrompt.section({ name: 'test:complete', order: 0, complete: true, text: 'Complete owner.' });
  const exclusive = await assembly(capture());
  complete();
  assert.deepEqual(exclusive.sections.map((row: {name: string}) => row.name), ['test:complete']);
});

test('a selected foreign execution host root cannot borrow the native PTC admission proof', async t => {
  const runtime = await createRuntime({ product: false, retry: false });
  t.after(() => runtime.dispose());
  const ctx = runtime.ctx;
  ctx.reflect.provide('ptcRuntime', { language: 'typescript', programFormat: 'scoped-repl', retainsState: true });
  await ctx.plugin((await loadHost('dsh-token-meter')).default).await();
  await ctx.plugin(compactContext, { guidance: true, pressureContext: true }).await();
  const { agent } = await runtime.createAgent({ sessionId: 'ptc-unverified-environment' });
  const read = ctx.sessionProjections.getProjections.bind(ctx.sessionProjections);
  ctx.sessionProjections.getProjections = (session: {seq: number}, keys: string[]) =>
    keys?.length === 1 && keys[0] === 'contextPressure' ? {
      asOfSeq: session.seq - 1, meta: { contextPressure: { registered: true, error: false, seq: session.seq - 1 } },
      values: { contextPressure: { projectedTokens: 900, contextWindow: 1000 } },
    } : read(session, keys);
  const { PtcToolRegistry } = await loadHost('dsh-tool-registry-ptc');
  const native = new PtcToolRegistry(agent.ctx, { name: 'run_code' });
  native.mountRoot();
  const entry = ctx.tools.get('run_code', agent);
  assert.ok(entry);
  const derived = { ...entry, origin: entry };
  const snapshot = async () => {
    const toolStep = ToolStep.capture(ctx.tools, agent);
    const prompt = await ctx.systemPrompt.assemble({ agent, scope: agent, toolStep });
    return { toolStep,
      guide: prompt.sections.find((s: {name: string}) => s.name === 'tool-compact-context:guidance')?.text ?? '',
      pressure: prompt.contexts.find((c: {name: string}) => c.name === 'tool-compact-context:pressure')?.text ?? '',
      sdk: prompt.sections.find((s: {name: string}) => s.name === 'tools:sdk')?.text ?? '' };
  };
  assert.match((await snapshot()).guide, /Context management/);
  let probes = 0;
  const remove = agent.ctx.tools.setHosts({
    register: () => () => {}, include: () => () => {},
    get: (name: string) => name === derived.name ? derived : undefined, getAll: () => [derived],
    bindings() { probes++; throw new Error('foreign bindings are not admission evidence'); },
    declaredBy() { probes++; return true; },
  });
  const selected = await snapshot();
  assert.equal(selected.toolStep.declarations[0], derived, 'the real Tools service selected the execution host entry');
  assert.match(selected.sdk, /\bcompact_context\b/, 'native PTC still owns SDK rendering for derived entries');
  assert.equal(selected.guide, '');
  assert.equal(selected.pressure, '');
  assert.equal(probes, 0, 'Extras did not consult lookalike proof methods');
  await remove();
  const restored = await snapshot();
  assert.match(restored.guide, /Context management/);
  assert.match(restored.pressure, /Estimated context use: ~90%/);
});
