import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { prepareRetryRegion } from '../../src/shared-compaction/retry-region.ts';
import { createRuntime, llm, load, MockAdapter, runTurn } from '../modules/retry/runtime.ts';

for (const change of ['surface append', 'engine rebound', 'insufficient summary room'] as const) {
  test(`retry region skips native writes: ${change}`, { timeout: 10_000 }, async t => {
    const runtime = await createRuntime({ product: false });
    t.after(() => runtime.dispose());
    const ctx = runtime.ctx as Context;
    const { default: TokenMeter } = await load<typeof import('@deepseek-ai/dsh-token-meter')>('dsh-token-meter');
    const { default: Basic } = await load<typeof import('@deepseek-ai/dsh-compaction-basic')>('dsh-compaction-basic');
    await ctx.plugin(TokenMeter).await();
    const config = { headroomTokens: 2000, retainTokens: 0, maxTokens: 1000,
      ...(change === 'insufficient summary room' ? { thresholdRatio: 1, headroomTokens: 1333 } : {}) };
    const engineFiber = ctx.plugin(Basic, config);
    await engineFiber.await();
    const provider = 'retry-region-local';
    const state = { events: [], frames: [], requests: [] };
    class Adapter extends MockAdapter {
      async resolveModel(provider: string, id: string) {
        return { provider, id, name: id, context: { contextWindow: 100_000 }, defaultMaxTokens: 1000 };
      }
    }
    runtime.ctx.llm.registerAdapter([provider], new Adapter(state, {
      failures: [2], failure: { code: 'EMPTY_RESPONSE', message: 'synthetic empty response' }, maxRetries: 1,
    }));
    const handle = await runtime.ctx.agents.create({ sessionId: 'retry-region-local', agentOptions: { provider, model: 'fixture' } });
    t.after(() => handle.dispose());
    let provedNoWrite = false;
    ctx.on('agent/request-finish', async ({ agent, turn, step, signal, reason }, next) => {
      if (reason.kind !== 'error') return next();
      const action = await next();
      assert.equal(action?.kind, 'retry');
      const before = agent.session.seq;
      assert.equal(await prepareRetryRegion(ctx, agent, turn, step + 1, signal), undefined);
      const prepared = await prepareRetryRegion(ctx, agent, turn, step, signal);
      if (change === 'insufficient summary room') {
        assert.equal(prepared, undefined, '999 fitted tokens cannot satisfy the native 1000-token minimum');
        assert.equal(agent.session.seq, before);
        provedNoWrite = true;
        return action;
      }
      assert.ok(prepared, 'the exact live step has a selectable older prefix');
      assert.equal(agent.session.seq, before, 'preparation did not touch the log');
      if (change === 'surface append') {
        agent.session.append('user/message', llm.createUserMessage({ content: [{ type: 'text', text: 'Changed after selection.' }],
          source: { kind: 'user' } }), { surfaceOp: 'append' });
      } else {
        const original = ctx.get('compaction');
        await engineFiber.dispose();
        await ctx.plugin(Basic, config).await();
        assert.notEqual(ctx.get('compaction'), original);
        assert.equal(agent.session.seq, before, 'engine rebinding left the surface and frontier intact');
      }
      const afterMutation = agent.session.seq;
      assert.equal(await prepared.run(signal), undefined);
      assert.equal(agent.session.seq, afterMutation, 'stale work emitted no native start marker');
      provedNoWrite = true;
      return action;
    }, { prepend: true });
    await runTurn(handle, 'Synthetic older project history. '.repeat(1000));
    await runTurn(handle, 'Verbatim current task.');
    assert.ok(provedNoWrite, 'the rejection was observed within a real stock retry');
    assert.equal(state.requests.length, 3, 'one warm request and two stock attempts; no summary request');
  });
}
