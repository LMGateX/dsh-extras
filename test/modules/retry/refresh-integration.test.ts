import assert from 'node:assert/strict';
import test from 'node:test';
import * as retryPlugin from '../../../src/modules/retry/index.ts';
import { mountRetryRefresh } from '../../../src/modules/retry/refresh.ts';
import { createRuntime, events, llm, MockAdapter, runTurn } from './runtime.ts';

const report = 'Current time reported by the harness: ';

test('unrelated session events skip agent lookup', () => {
  let observe!: (session: unknown, event: { type: string }) => void;
  let lookups = 0;
  const scope = {
    effect() {},
    on(name: string, handler: typeof observe) {
      if (name === 'session/event') observe = handler;
    },
    agents: { get() { lookups++; } },
    systemPrompt: { context() {} },
    inject(_: unknown, mount: (child: unknown) => void) { mount(this); },
  };
  mountRetryRefresh(scope as any, () => { throw new Error('unexpected policy read'); });
  observe({}, { type: 'user/message' });
  observe({}, { type: 'assistant/message' });
  assert.equal(lookups, 0);
  for (const type of ['step/start', 'step/end', 'turn/end', 'llm/retry', 'llm/retry-started']) observe({}, { type });
  assert.equal(lookups, 5);
});

test('only post-backoff candidates read committed positions; effects need fresh policy and both records', async t => {
  const runtime = await createRuntime({ product: false });
  try {
    let enabled = false;
    let codes: string[] = [], providers: string[] = [];
    await runtime.ctx.plugin((scope: any) => retryPlugin.apply(scope, {
      ...retryPlugin.Config({}), refreshTimeOnRetry: { get: () => enabled },
      refreshErrorCodes: { get: () => codes }, providers: { get: () => providers },
    })).await();
    for (const route of ['off', 'code-miss', 'route-miss', 'enable', 'changed', 'missing']) {
      enabled = route !== 'off' && route !== 'enable';
      codes = route === 'code-miss' ? [] : ['TIMEOUT'];
      providers = route === 'route-miss' ? ['elsewhere'] : [];
      const handle = await runtime.createAgent({ sessionId: route, route, adapter: {
        failure: { code: 'TIMEOUT', message: 'offline' },
      } });
      const session = handle.agent.session;
      runtime.ctx.on('session/event', (source: any, event: any) => {
        if (source === session && event.type === 'llm/retry' && route === 'enable') enabled = true;
      });
      const reads: number[][] = [];
      const read = session.readEvents.bind(session);
      t.mock.method(session, 'readEvents', async (from: number, to: number) => {
        reads.push([from, to]);
        const records = await read(from, to);
        if (route === 'changed') codes = [];
        if (route === 'missing' && records[0]?.type === 'llm/retry-started') return [];
        return records;
      });
      const state = await runTurn(handle);
      assert.equal(state.requests.length, 2, route);
      const pair = state.events.filter(e => e.type === 'llm/retry' || e.type === 'llm/retry-started');
      assert.equal(pair.length, 2, route);
      const expected = ['enable', 'changed', 'missing'].includes(route) ? pair.map(e => [e.seq, e.seq + 1]) : [];
      assert.deepEqual(reads, expected, route);
      assert.equal(JSON.stringify(state.requests[1]!.messages).includes(report), route === 'enable', route);
    }
  } finally { await runtime.dispose(); }
});

test('an auxiliary call sharing the session and signal cannot replace loop provenance', async () => {
  const runtime = await createRuntime({ config: {
    refreshTimeOnRetry: true, refreshErrorCodes: [], refreshUpstreamCodes: ['stream_timeout'],
  } });
  try {
    const handle = await runtime.createAgent({ sessionId: 'auxiliary', adapter: {
      failure: { code: 'stream_timeout', message: 'retry this loop request' },
    } });
    const auxiliary = runtime.registerMock('auxiliary', { failure: { code: 'stream error', message: 'different mapping' } });
    let intervened = false;
    runtime.ctx.on('llm/stream', async function* (options: any, next: () => AsyncIterable<any>) {
      for await (const chunk of next()) {
        if (!intervened && llm.isAgentLoopRequest(options) && chunk.type === 'finish' && chunk.reason.kind === 'error') {
          intervened = true;
          for await (const _ of runtime.ctx.llm.stream({
            provider: 'auxiliary', model: options.model, sessionId: options.sessionId, signal: options.signal, purpose: 'compaction', messages: [],
          })) { /* consume the separate offline call */ }
        }
        yield chunk;
      }
    }, { prepend: true });
    const state = await runTurn(handle);
    assert.equal(auxiliary.requests.length, 1);
    assert.equal(state.requests.length, 2);
    assert.equal(auxiliary.requests[0]!.signal, state.requests[0]!.signal);
    assert.ok(JSON.stringify(state.requests[1]!.messages).includes(report));
    assert.ok(!JSON.stringify(auxiliary.requests[0]!.messages).includes(report));
  } finally { await runtime.dispose(); }
});

test('the option is inert during a native always retry even for EMPTY_RESPONSE', async () => {
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
  const state = { events: [] as any[], frames: [], requests: [] };
  try {
    class AlwaysAdapter extends MockAdapter {
      providerRetryPolicy() {
        return llm.resolveRetryPolicy({ mode: 'always', backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } }, 'always-fixture');
      }
    }
    runtime.ctx.llm.registerAdapter(['always-fixture'], new AlwaysAdapter(state, { failures: 0, emptyFirst: true }));
    const handle = await runtime.ctx.agents.create({
      sessionId: 'always-fixture', agentOptions: { provider: 'always-fixture', model: 'integration-model' },
    });
    try {
      runtime.ctx.on('session/event', (session: any, event: any) => { if (session === handle.agent.session) state.events.push(event); });
      await runTurn({ ...handle, state });
      assert.equal(state.requests.length, 2);
      assert.equal(events(state, 'llm/retry')[0].data.mode, 'always');
      assert.ok(!JSON.stringify(state.requests).includes(report));
    } finally { await handle.dispose(); }
  } finally { await runtime.dispose(); }
});

test('overlapping final and upstream matches sample once; a duplicate committed pair admits no sample', async () => {
  const runtime = await createRuntime({ config: {
    refreshTimeOnRetry: true, refreshErrorCodes: ['TRANSPORT'], refreshUpstreamCodes: ['stream_timeout'],
  } });
  try {
    for (const duplicate of [false, true]) {
      const route = `duplicate-${duplicate}`;
      const handle = await runtime.createAgent({ sessionId: route, route, adapter: {
       failure: { code: 'stream_timeout', message: 'offline' },
        delayMs: 15,
      } });
      let added = false;
      runtime.ctx.on('session/event', (session: any, event: any) => {
        if (duplicate && !added && session === handle.agent.session && event.type === 'llm/retry') {
          added = true;
          queueMicrotask(() => session.append('llm/retry', event.data));
        }
      });
      const state = await runTurn(handle);
      assert.equal(state.requests.length, 2);
      assert.equal(events(state, 'llm/retry').length, duplicate ? 2 : 1);
      assert.equal(events(state, 'llm/retry-started').length, 1);
      assert.equal(JSON.stringify(state.requests[1]!.messages).includes(report), !duplicate);
      assert.equal(events(state, 'user/message').filter(e => e.data.source.kind === 'runtime-context' && JSON.stringify(e).includes(report)).length, duplicate ? 0 : 1);
    }
  } finally { await runtime.dispose(); }
});

test('disabling then re-enabling does not resurrect a prior sample on nonmatching retries', async () => {
  const runtime = await createRuntime({ product: false });
  try {
    let enabled = true, count = 0;
    await runtime.ctx.plugin((scope: any) => retryPlugin.apply(scope, {
      ...retryPlugin.Config({}), refreshTimeOnRetry: { get: () => enabled },
    })).await();
    const handle = await runtime.createAgent({ sessionId: 'toggle-clock', adapter: {
      failure: { code: 'TIMEOUT', message: 'offline' }, failures: [2, 3], emptyFirst: true, maxRetries: 4,
    } });
    runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session === handle.agent.session && event.type === 'llm/retry') enabled = ++count !== 2;
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 4);
    assert.equal(events(state, 'user/message').filter(e => e.data.source.kind === 'runtime-context' && JSON.stringify(e).includes(report)).length, 1);
  } finally { await runtime.dispose(); }
});

test('mixed failures and identical clock readings do not invent a new snapshot', async t => {
  t.mock.method(Date, 'now', () => 1893456000000);
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
  try {
    let emptyCount = 0;
    const handle = await runtime.createAgent({ sessionId: 'mixed-fixed-clock', adapter: {
      failure: { code: 'TIMEOUT', message: 'offline' }, failures: [2], maxRetries: 5, emptyWhen: () => emptyCount++ < 2,
    } });
    const state = await runTurn(handle);
    assert.deepEqual(events(state, 'llm/retry').map(e => e.data.failure.code), ['EMPTY_RESPONSE', 'TIMEOUT', 'EMPTY_RESPONSE']);
    assert.equal(state.requests.length, 4);
    assert.ok(!JSON.stringify(state.requests[0]!.messages).includes(report));
    assert.ok(JSON.stringify(state.requests[1]!.messages).includes(report + '2030-01-01T00:00:00.000Z'));
    for (const req of state.requests.slice(2)) assert.deepEqual(req.messages, state.requests[1]!.messages);
    assert.equal(events(state, 'user/message').filter(e => e.data.source.kind === 'runtime-context').length, 1);
  } finally { await runtime.dispose(); }
});

test('no budget and cancellation at retry-started do not admit a time snapshot', async () => {
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
  try {
    for (const maxRetries of [0, 1]) {
      const route = `budget-${maxRetries}`;
      const handle = await runtime.createAgent({ sessionId: route, route, adapter: { failures: 0, emptyWhen: () => true, maxRetries } });
      await runTurn(handle);
      assert.equal(handle.state.requests.length, maxRetries + 1);
      assert.equal(handle.state.requests.some((req: any) => JSON.stringify(req.messages).includes(report)), maxRetries === 1);
    }
    const handle = await runtime.createAgent({ sessionId: 'cancel-on-started', route: 'cancel', adapter: { failures: 0, emptyFirst: true } });
    runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session === handle.agent.session && event.type === 'llm/retry-started') handle.agent.cancel();
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 1);
    assert.equal(events(state, 'llm/retry-started').length, 1);
    assert.ok(!events(state, 'user/message').some(e => e.data.source.kind === 'runtime-context'));
  } finally { await runtime.dispose(); }
});

test('upstream refresh selects only classifier-proven names and never every TRANSPORT', async () => {
  const runtime = await createRuntime({ config: {
    refreshTimeOnRetry: true, refreshErrorCodes: [], refreshUpstreamCodes: ['stream_timeout'],
  } });
  try {
    const cases = [
      { name: 'structured', code: 'stream_timeout', message: 'failure', refresh: true },
      { name: 'wrapped', code: 'PI_AI_ERROR', message: 'Error Code stream_timeout: details', refresh: true },
      { name: 'other-map', code: 'stream error', message: 'stream_timeout is only mentioned', refresh: false },
      { name: 'native', code: 'TRANSPORT', message: 'Error Code stream_timeout: not a mapping', refresh: false },
    ];
    await Promise.all(cases.map(async ({ name, code, message, refresh }) => {
      const handle = await runtime.createAgent({ sessionId: name, route: name, adapter: { failure: { code, message } } });
      const state = await runTurn(handle);
      assert.equal(state.requests.length, 2);
      assert.equal(events(state, 'llm/retry')[0].data.failure.code, 'TRANSPORT');
      assert.ok(!JSON.stringify(state.requests[0]!.messages).includes(report));
      assert.equal(JSON.stringify(state.requests[1]!.messages).includes(report), refresh, name);
    }));
  } finally { await runtime.dispose(); }
});

test('a custom structured code refreshes only when native policy and route admit it', async () => {
  const code = 'TEMPORARY_NEW_PROVIDER_CODE';
  const runtime = await createRuntime({ config: {
   refreshTimeOnRetry: true, refreshErrorCodes: [code, 'AUTH'], providers: ['selected', 'native-refuses', 'auth'],
  } });
  try {
    for (const [name, failureCode, allow, refresh] of [
      ['selected', code, true, true], ['other', code, true, false],
      ['native-refuses', code, false, false], ['auth', 'AUTH', true, false],
    ] as const) {
      const handle = await runtime.createAgent({ sessionId: name, route: name, adapter: {
        failure: Object.assign(Object.create(null), { code: failureCode, message: 'offline' }),
        retryableCodes: [allow ? failureCode : 'EMPTY_RESPONSE'],
      } });
      const state = await runTurn(handle);
      assert.equal(state.requests.length, allow ? 2 : 1);
      assert.equal(state.requests.some(req => JSON.stringify(req.messages).includes(report)), refresh);
    }
  } finally { await runtime.dispose(); }
});

test('retry-owner delegation cannot synthesize a clock without the native event pair', async () => {
  const runtime = await createRuntime({ retry: false, config: { refreshTimeOnRetry: true } });
  try {
    const finishes: string[] = [];
    runtime.ctx.on('agent/request-finish', async ({ reason }: any, next: () => Promise<any>) => {
      finishes.push(reason.kind);
      return reason.kind === 'error' ? { kind: 'retry' } : next();
    });
    const handle = await runtime.createAgent({ sessionId: 'other-retry-owner', adapter: { failures: 0, emptyFirst: true } });
    const state = await runTurn(handle);
    assert.deepEqual(finishes, ['error', 'stop']);
    assert.equal(state.requests.length, 2);
    assert.equal(events(state, 'llm/retry-started').length, 0);
    assert.deepEqual(state.requests[0]!.messages, state.requests[1]!.messages);
  } finally { await runtime.dispose(); }
});

test('an explicitly retried generic native code still needs a transient status', async () => {
  const runtime = await createRuntime({ config: {
    refreshTimeOnRetry: true, refreshErrorCodes: ['PI_AI_ERROR', 'UNKNOWN', 'QUOTA'],
  } });
  try {
    for (const [code, status, refresh] of [
      ['PI_AI_ERROR', 503, true], ['UNKNOWN', 503, true], ['UNKNOWN', 401, false], ['QUOTA', 503, false],
    ] as const) {
      const route = `${code}-${status}`;
      const handle = await runtime.createAgent({ sessionId: route, route, adapter: {
        failure: { code, status, message: 'offline' }, retryableCodes: [code],
      } });
      const state = await runTurn(handle);
      assert.equal(events(state, 'llm/retry-started').length, 1);
      assert.equal(state.requests.length, 2);
      assert.equal(JSON.stringify(state.requests[1]!.messages).includes(report), refresh);
    }
  } finally { await runtime.dispose(); }
});

test('refresh eligibility uses the accepted route list after native backoff', async () => {
  const runtime = await createRuntime({ product: false });
  try {
    let providers = ['elsewhere'];
    await runtime.ctx.plugin((scope: any) => retryPlugin.apply(scope, {
      ...retryPlugin.Config({ refreshTimeOnRetry: true }), providers: { get: () => providers },
    })).await();
    const route = 'candidate-route';
    const handle = await runtime.createAgent({ sessionId: route, route, adapter: {
      failure: { code: 'EMPTY_RESPONSE', message: 'native empty' },
    } });
    runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session === handle.agent.session && event.type === 'llm/retry') providers = [route];
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 2);
    assert.ok(!JSON.stringify(state.requests[0]!.messages).includes(report));
    assert.ok(JSON.stringify(state.requests[1]!.messages).includes(report));
  } finally { await runtime.dispose(); }
});

test('suppressed context and manually resumed turns keep their native retry, without a clock', async () => {
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
  try {
    const suppressed = await runtime.createAgent({ sessionId: 'suppressed', route: 'suppressed', adapter: { failures: 0, emptyFirst: true } });
    suppressed.agent.ctx.systemPrompt.suppressRuntimeContext();
    await runTurn(suppressed);
    const manual = await runtime.createAgent({ sessionId: 'manual', route: 'manual', adapter: { failures: 0, emptyFirst: true } });
    manual.agent.followup(llm.createUserMessage({ content: [], source: { kind: 'retry' } }));
    await manual.agent.whenIdle();
    for (const { state } of [suppressed, manual]) {
      assert.equal(state.requests.length, 2);
      assert.equal(events(state, 'llm/retry-started').length, 1);
      assert.ok(!JSON.stringify(state.requests).includes(report));
    }
  } finally { await runtime.dispose(); }
});

test('module unload during native backoff does not add a clock or cancel the host retry', async () => {
  const runtime = await createRuntime({ product: false });
  try {
    const plugin = runtime.ctx.plugin(retryPlugin, { refreshTimeOnRetry: true });
    await plugin.await();
    const handle = await runtime.createAgent({ sessionId: 'unload-refresh', adapter: {
      failure: { code: 'EMPTY_RESPONSE', message: 'offline' }, delayMs: 40,
    } });
    const began = Promise.withResolvers<void>();
    runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session === handle.agent.session && event.type === 'llm/retry') began.resolve();
    });
    const turn = runTurn(handle);
    await began.promise;
    await plugin.dispose();
    const state = await turn;
    assert.equal(state.requests.length, 2);
    assert.equal(events(state, 'llm/retry-started').length, 1);
    assert.ok(!JSON.stringify(state.requests).includes(report));
  } finally { await runtime.dispose(); }
});
