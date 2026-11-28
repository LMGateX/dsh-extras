/** Exact alpha.3 step declarations and prompt assembly with offline adapters. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import * as compactContext from '../../../src/modules/compact-context/index.ts';
import { createRuntime } from '../retry/runtime.ts';
import { loadHost } from '../../integration/loader-harness.ts';

for (const mode of ['native', 'ptc']) test(`guidance follows the exact alpha.3 ${mode} step and live scope`, async t => {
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
    ctx.reflect.provide('ptcRuntime', { language: 'typescript', programFormat: 'repl' });
    // The stock PTC root exposes only run_code through ctx.tools; bindings are separate.
    const root = new PtcToolRegistry(one.agent.ctx, { name: 'run_code' });
    one.agent.ctx.tools.setRoot(root);
    assert.deepEqual(ctx.tools.getAll(one.agent).map((d: {name: string}) => d.name), ['run_code']);
  }
  const capture = () => ToolStep.capture(ctx.tools, one.agent);
  const guidance = async (agent: any, toolStep?: ToolStep) => (await ctx.systemPrompt.assemble({ agent, scope: agent, toolStep }))
    .sections.find((s: {name: string}) => s.name === 'tool-compact-context:guidance')?.text ?? '';
  const first = capture();
  assert.match(await guidance(one.agent, first), /Context management/);
  assert.equal(await guidance(two.agent, first), '', 'a declaration cannot be borrowed by another Agent');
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
