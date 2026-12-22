import test from 'node:test';
import assert from 'node:assert/strict';
import { Context, symbols } from '@deepseek-ai/cordis';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { resolveConfig } from '../../../src/modules/compact-context/config.ts';
import { installPtcTimeoutOverride } from '../../../src/modules/compact-context/ptc-timeout.ts';
import { installCompactionReasoning, type ReasoningCapability } from '../../../src/shared-compaction/runtime.ts';

test('injected reads fetch the reflection table once per adapter check and publish only transitions', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(LlmRuntime).await();
  const raw = (ctx.llm as unknown as Record<symbol, LlmRuntime>)[symbols.original]!;
  const ptc = { resolve(request: { timeoutMs?: number }) { return request; } };
  ctx.reflect.provide('ptcRuntime', ptc);
  for (let i = 0; i < 64; i++) ctx.reflect.provide(`unrelated${i}`, {});
  let injected!: Context;
  await ctx.plugin({ name: 'lookup', inject: ['llm', 'ptcRuntime'], apply(scope) { injected = scope; } }).await();
  const states: ReasoningCapability[] = [];
  const stop = installCompactionReasoning(ctx, { enabled: true, rules: [] }, value => states.push(value));
  const stopPtc = installPtcTimeoutOverride(ctx, resolveConfig({ ptcTimeoutMs: 300000 }))!;
  try {
    const reflect = ctx.reflect;
    const descriptor = Object.getOwnPropertyDescriptor(reflect, 'store')!;
    let reads = 0;
    Object.defineProperty(reflect, 'store', { configurable: true, get() { reads++; return descriptor.value; } });
    try {
      for (let i = 0; i < 20; i++) {
        void injected.llm;
        Reflect.get(injected, 'ptcRuntime');
      }
      assert.equal(reads, 40);
    } finally {
      Object.defineProperty(reflect, 'store', descriptor);
    }
    assert.deepEqual(states, [{ phase: 'active' }]);
    assert.equal(ptc.resolve({}).timeoutMs, 300000);

    // Cordis set does not emit internal/service. A known lookup must check other isolates.
    const isolated = ctx.isolate('llm');
    const remove = isolated.reflect.provide('llm', raw);
    isolated.reflect.set('llm', {});
    void injected.llm;
    void injected.llm;
    assert.equal(Object.hasOwn(raw, 'stream'), false);
    assert.deepEqual(states.slice(1), [{ phase: 'unavailable', reason: 'unverified native LlmRuntime lineage' }]);
    isolated.reflect.set('llm', Object.preventExtensions(Object.create(LlmRuntime.prototype)));
    void injected.llm;
    assert.deepEqual(states[2], { phase: 'unavailable', reason: 'unverified or non-replaceable stream descriptor' });
    await remove();
    void injected.llm;
    assert.deepEqual(states.slice(3), [{ phase: 'active' }]);
    assert.equal(Object.hasOwn(raw, 'stream'), true);

    const other = ctx.isolate('ptcRuntime');
    const first = { resolve: (request: { timeoutMs?: number }) => request };
    const second = { resolve: first.resolve };
    other.reflect.provide('ptcRuntime', first);
    assert.equal(first.resolve({}).timeoutMs, 300000);
    other.reflect.set('ptcRuntime', second);
    Reflect.get(injected, 'ptcRuntime');
    assert.equal(first.resolve({}).timeoutMs, undefined);
    assert.equal(second.resolve({}).timeoutMs, 300000);
    const foreign = () => ({ timeoutMs: 1 });
    second.resolve = foreign;
    Reflect.get(injected, 'ptcRuntime');
    stopPtc();
    assert.equal(second.resolve, foreign);
  } finally {
    stopPtc();
    stop();
  }
  assert.equal(Object.hasOwn(raw, 'stream'), false);
  assert.equal(ptc.resolve({}).timeoutMs, undefined);
});
