/** Offline request-body acceptance: real LOOP, stock retry, stock Basic and Responses serializer. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime, load, runTurn } from './runtime.ts';
import { loaderFixture } from '../../integration/loader-harness.ts';
import * as retry from '../../../src/modules/retry/index.ts';
import type { Distribution } from '../../../src/types.ts';

const message = (text: string) => ({ type: 'message', id: 'msg_probe', status: 'completed',
  role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text, annotations: [] }] });

function streamResponse(item: ReturnType<typeof message> | { type: string; id: string; call_id: string; name: string; arguments: string }) {
  const wire = [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], arguments: '' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_probe', status: 'completed', output: [item],
      usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } } },
  ];
  return new Response(wire.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

const scenarios = ['success', 'exhaust', 'bad-summary', 'zero', 'no-older-history', 'cancel', 'off', 'manual-only',
  'preset', 'preset-missing', 'preset-exact-meter', 'switch-to-time', 'unload', 'deadline',
  'failed-transaction-close', 'already-locked', 'pretend-retry'] as const;
for (const scenario of scenarios) test(`native Responses retry compaction: ${scenario}`, { timeout: 10_000 }, async t => {
  const budget = scenario === 'zero' ? 0 : scenario === 'exhaust' ? 5 : 2;
  const mode = scenario === 'off' ? 'off' : 'compact';
  const exactMeter = scenario === 'preset-exact-meter';
  const scoped = scenario === 'preset' || scenario === 'preset-missing' || exactMeter;
  const pretend = scenario === 'pretend-retry';
  const changesSettings = scenario === 'switch-to-time' || scenario === 'unload';
  const deadline = scenario === 'deadline';
  if (deadline) {
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 60_000 ? 900 : ms));
  }
  const provider = 'offline-responses', origin = 'https://compact-wire.invalid';
  const key = 'EXTRAS_TEST_ONLY_WIRE_KEY';
  const saved = process.env[key];
  process.env[key] = 'offline-test-key';
  t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  const config = { refreshMode: mode, refreshTimeOnRetry: true };
  const runtime = await createRuntime({ config, product: !scoped && !changesSettings, retry: !pretend, persistent: !pretend });
  t.after(() => runtime.dispose());
  const { ctx } = runtime;
  const dist: Distribution = { name: 'dsh-extras-retry', moduleIds: ['retry'], modulePlugins: { retry } };
  const settings = (next: Record<string, unknown>) => ({ modules: { retry: { ...config, ...next } }, migration: { auto: false } });
  const fixture = scoped || changesSettings ? await loaderFixture(t, dist, settings({}), ctx) : undefined;
  if (fixture) {
    await fixture.ready();
    ctx.get('credentials').resolve = async () => ({ value: 'offline-wire-fixture' });
  }
  await ctx.plugin(await load('dsh-llm-pi-ai'), { providers: { [provider]: {
    api: 'openai-responses', apiKeyEnv: key, baseURL: origin + '/v1',
    models: [{ id: 'fixture', contextWindow: 100_000, maxTokens: 1500 }],
    retryPolicy: { mode: 'normal', maxRetries: budget, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  } } }).await();
  await ctx.plugin((await load<any>('dsh-token-meter')).default).await();
  const basic = (await load<any>('dsh-compaction-basic')).default;
  const engineConfig = { auto: scenario !== 'manual-only', headroomTokens: 2000, retainTail: true, retainTokens: exactMeter ? 4000 : 0, maxTokens: 1000 };
  if (scoped) {
    fixture!.importTable.set('@deepseek-ai/dsh-compaction-basic', basic);
    if (exactMeter) {
      const meter = ctx.get('tokenMeter');
      fixture!.importTable.set('@deepseek-ai/dsh-token-meter', { inject: [], apply(owner: any) {
        const service = { measure(...args: unknown[]) {
          const measurement = meter.measure(...args);
          return { ...measurement, nodes: measurement.nodes.map((node: any) => ({ ...node, tokens: Math.ceil(node.tokens / 3) })) };
        } };
        owner.reflect.provide('tokenMeter', service);
      } });
    }
    await ctx.plugin((await load<any>('dsh-agent-preset-registry')).default, { default: 'offline' }).await();
    const presets = ctx.get('agentPresets');
    const plugins = scenario === 'preset-missing' ? [] : [{ id: 'compaction', name: 'cordis:group', group: true,
      isolate: { compaction: true, ...(exactMeter ? { tokenMeter: true } : {}) }, config: [
        ...(exactMeter ? [{ id: 'provider-meter', name: '@deepseek-ai/dsh-token-meter' }] : []),
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: engineConfig },
      ] }];
    t.after(await presets.register({ id: 'offline', plugins }));
    if (scenario === 'preset-missing') await ctx.plugin(basic, engineConfig).await();
  } else await ctx.plugin(basic, engineConfig).await();
  const options = { sessionId: 'compact-wire-' + scenario, agentOptions: { provider, model: 'fixture' },
    ...(scoped ? { setup: async (scope: any) => { await scope.get('agentPresets').mount(scope, 'offline'); } } : {}) };
  const handle = await ctx.agents.create(options);
  t.after(() => handle.dispose());
  const { agent } = handle;
  if (pretend) ctx.on('agent/request-finish', async ({ reason, retryPolicy, turn, step }: any, next: () => Promise<any>) => {
    if (reason.kind !== 'error') return next();
    const { failure } = reason;
    assert.equal(failure.code, 'EMPTY_RESPONSE');
    const session = agent.session;
    const actual = (await session.readEvents(session.seq - 1))[0];
    assert.equal(actual.type, 'assistant/attempt');
    const scheduled = session.append('assistant/attempt', actual.data);
    const started = session.append('assistant/attempt', actual.data);
    const { mode, maxRetries, retryableCodes, initialDelayMs, maxDelayMs, jitterRatio } = retryPolicy;
    const retryId = 'no-native-retry-record';
    const policyKey = JSON.stringify([mode, maxRetries, [...retryableCodes].sort(), initialDelayMs, maxDelayMs, jitterRatio]);
    ctx.emit('session/event', session, { ...scheduled, type: 'llm/retry',
      data: { provider, failure, mode, maxRetries, policyKey, turn, step, retryId, retry: 1 } });
    ctx.emit('session/event', session, { ...started, type: 'llm/retry-started', data: { turn, step, retryId, retry: 1 } });
    return { kind: 'retry' };
  });
  if (scenario === 'failed-transaction-close') {
    const nativeAppend = agent.session.append.bind(agent.session);
    t.mock.method(agent.session, 'append', (event: string, ...args: unknown[]) => {
      if (event === 'compaction/end') throw new Error('isolated fixture storage rejected compaction close');
      return nativeAppend(event, ...args);
    });
  }
  if (scenario === 'preset') assert.equal(agent.ctx.get('compaction'), undefined, 'only the isolated preset owns compaction');
  if (scenario === 'preset-missing') assert.ok(ctx.get('compaction'), 'unrelated Host compaction is available but must not be borrowed');
  const tool = 'count_once', toolId = 'fixture_call';
  let executions = 0;
  ctx.tools.register({ name: tool, description: 'Count tool executions.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'integer' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    async execute() { return ++executions; },
  });

  const old = 'OLDER_DATA_123 ', recent = 'CURRENT_JOB_987 ', summary = 'SAFE_CHECKPOINT_421';
  const retained = 'RETAIN_FOR_THIS_ROUTE_654 ';
  let phase: 'warm' | 'tool' | 'retry' = 'warm';
  let auxiliary = 0, summaryActive = false;
  let update: Promise<unknown> | undefined;
  let summaryAborted = false;
  const primary: { input: unknown; old: boolean; task: boolean; checkpoint: boolean; clock: boolean; tool: boolean }[] = [];
  ctx.on('llm/stream', async function* (options: any, next: () => AsyncIterable<unknown>) {
    if (options.purpose !== 'compaction') { yield* next(); return; }
    auxiliary++; summaryActive = true;
    try { yield* next(); } finally { summaryActive = false; }
  }, { prepend: true });
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    assert.equal(req.url, origin + '/v1/responses');
    const { input: entries } = await req.json();
    if (summaryActive) {
      if (scenario === 'cancel') { agent.cancel({ kind: 'user' }); throw new Error('offline summary cancelled'); }
      if (changesSettings) {
        update = fixture!.update(settings(scenario === 'unload' ? { enabled: false } : { refreshMode: 'time' }));
        void update.catch(() => {});
      }
      if (changesSettings || deadline) {
        return new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error('offline fixture did not receive cancellation')), 2_000);
          req.signal.addEventListener('abort', () => {
            summaryAborted = true; clearTimeout(timer); reject(req.signal.reason);
          }, { once: true });
        });
      }
      return streamResponse(message(scenario === 'bad-summary' ? '' : summary));
    }
    if (phase === 'warm') return streamResponse(message('Understood the old project.'));
    if (phase === 'tool') {
      phase = 'retry';
      return streamResponse({ type: 'function_call', id: 'fc_probe', call_id: toolId, name: tool, arguments: '{}' });
    }
    const wire = JSON.stringify(entries);
    primary.push({ input: entries, old: wire.includes(old), task: wire.includes(recent), checkpoint: wire.includes(summary),
      clock: wire.includes('Current time reported by the harness:'), tool: entries.some((x: any) => x.type === 'function_call_output' && x.call_id === toolId) });
    if (scenario === 'already-locked' && primary.length === 1) {
      agent.session.append('compaction/start', { turn: 2, compactionId: 'offline-preexisting-lock' });
    }
    return streamResponse(message(primary.length === 1 || scenario === 'exhaust'
      || scenario === 'switch-to-time' && primary.length === 2 ? '' : 'Recovered.'));
  });

  if (scenario !== 'no-older-history') await runTurn(handle, old.repeat(2200));
  if (exactMeter) await runTurn(handle, retained.repeat(2000));
  phase = 'tool';
  await runTurn(handle, recent.repeat(750));
  await update;
  if (changesSettings || deadline) assert.equal(summaryAborted, true, 'admission loss or deadline must cancel the native summary');
  const events = await agent.session.readEvents();
  const retries = events.filter((e: any) => e.type === 'llm/retry').map((e: any) => e.data.retry);
  const terminal = events.filter((e: any) => e.type === 'turn/end').at(-1).data.reason;
  const commits = scenario === 'success' || scenario === 'exhaust' || scenario === 'preset' || exactMeter;
  const closeFailed = scenario === 'failed-transaction-close';
  const locked = scenario === 'already-locked';
  const compacts = commits || changesSettings || deadline || closeFailed || scenario === 'bad-summary' || scenario === 'cancel';
  assert.equal(executions, 1);
  const canRetry = !closeFailed && !locked && scenario !== 'zero' && scenario !== 'cancel';
  assert.equal(primary.length, scenario === 'exhaust' ? 6 : scenario === 'switch-to-time' ? 3 : canRetry ? 2 : 1);
  assert.equal(auxiliary, Number(compacts));
  assert.ok(primary.every(x => x.task && x.tool && !x.clock));
  assert.equal(primary[0].old, scenario !== 'no-older-history');
  assert.equal(primary[0].checkpoint, false);
  const started = events.findIndex((e: any) => e.type === 'llm/retry-started');
  const begin = events.findIndex((e: any) => e.type === 'compaction/start');
  const end = events.findIndex((e: any) => e.type === 'compaction/end');
  assert.equal(begin >= 0, compacts || locked); assert.equal(end >= 0, compacts && !closeFailed);
  if (compacts) assert.ok(started >= 0 && begin > started && (closeFailed || end > begin));
  if (closeFailed) assert.equal(events.filter((e: any) => e.type === 'compaction/summary').length, 1);
  if (commits) {
    assert.ok(primary.slice(1).every(x => x.checkpoint && !x.old));
    if (exactMeter) assert.ok(JSON.stringify(primary[1]!.input).includes(retained), 'the Basic provider’s own token prices determine the retained tail');
    assert.equal(events.filter((e: any) => e.type === 'compaction/summary').length, 1);
    assert.ok(end < events.findLastIndex((e: any) => e.type === 'assistant/message' || e.type === 'assistant/attempt'));
  } else {
    for (const attempt of primary.slice(1)) assert.deepEqual(attempt.input, primary[0].input);
  }
  assert.equal(events.filter((e: any) => e.type === 'step/start').length, scenario === 'no-older-history' ? 2 : exactMeter ? 4 : 3);
  assert.deepEqual(retries, scenario === 'exhaust' ? [1, 2, 3, 4, 5] : scenario === 'switch-to-time' ? [1, 2] : scenario === 'zero' || pretend ? [] : [1]);
  assert.equal(terminal.kind, scenario === 'cancel' ? 'aborted' : closeFailed || locked || ['zero', 'exhaust'].includes(scenario) ? 'error' : 'completed');
  if (closeFailed || locked) assert.match(terminal.error.message, /did not close cleanly/);
  if (scenario === 'success') {
    await handle.dispose();
    const reopened = await ctx.agents.resume({ resumeSessionId: options.sessionId, agentOptions: options.agentOptions });
    t.after(() => reopened.dispose());
    const replay = await reopened.agent.session.readEvents();
    assert.equal(replay.filter((e: any) => e.type === 'compaction/summary').length, 1);
    await runTurn(reopened, 'A new, successful turn after reopen.');
    assert.equal(auxiliary, 1, 'replaying the stored retry does not trigger compaction again');
    assert.ok(primary.at(-1)!.checkpoint && !primary.at(-1)!.old);
  }
});
