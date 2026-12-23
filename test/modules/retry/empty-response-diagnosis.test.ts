import assert from 'node:assert/strict';
import test from 'node:test';
import { attemptChunks, createRuntime, events, load, runTurn } from './runtime.ts';

const marker = 'Offline retry clock: 2030-01-01T00:00:01Z';
const emptyUntilClockChanges = (messages: unknown) => !JSON.stringify(messages).includes(marker);

test('even an unthrottled stock clock stays unchanged through five EMPTY_RESPONSE retries, then Goal disarms', { timeout: 5000 }, async () => {
  const runtime = await createRuntime();
  try {
    const { ctx } = runtime;
    await ctx.plugin(await load('dsh-time-context'), { refreshIntervalMs: 0, timeZone: 'UTC' }).await();
    await ctx.plugin((await load<any>('dsh-goal')).default).await();
    const handle = await runtime.createAgent({
      sessionId: 'empty-clock-exhaustion',
      adapter: { failures: 0, maxRetries: 5, emptyWhen: emptyUntilClockChanges },
    });
    // Arm before attaching the driver, so the fixture controls the first input.
    const goal = ctx.goals.create(handle.agent, { objective: 'Offline empty-response reproduction' });
    await ctx.plugin(await load('dsh-goal-round-driver')).await();
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 6);
    assert.match(JSON.stringify(state.requests[0]!.messages), /Time sampled while preparing turn 1, step 1/);
    for (const attempt of state.requests) assert.deepEqual(attempt.messages, state.requests[0]!.messages);
    assert.deepEqual(events(state, 'llm/retry').map(event => event.data.retry), [1, 2, 3, 4, 5]);
    assert.equal(events(state, 'step/start').length, 1);
    assert.deepEqual(events(state, 'turn/end').at(-1).data.reason, {
      kind: 'error',
      error: { code: 'EMPTY_RESPONSE', message: 'provider returned a completed response with no visible content' },
    });
    const stopped = ctx.goals.get(handle.agent);
    assert.equal(stopped.phase, 'active');
    assert.equal(stopped.activation, 'disarmed');
    assert.equal(stopped.revision, goal.revision);
  } finally { await runtime.dispose(); }
});

test('a retry-only runtime context change reaches the next native attempt in the same step', { timeout: 5000 }, async () => {
  const runtime = await createRuntime();
  try {
    const { ctx } = runtime;
    const stamped = new WeakSet<AbortSignal>();
    ctx.systemPrompt.context({
      name: 'offline-retry-clock', order: 999,
      text: ({ signal }: { signal?: AbortSignal }) => signal && stamped.has(signal) ? marker : '',
    });
    ctx.on('agent/request-finish', async ({ signal, reason }: any, next: () => Promise<any>) => {
      const decision = await next();
      if (decision?.kind === 'retry' && reason.kind === 'error' && reason.failure.code === 'EMPTY_RESPONSE' && !signal.aborted) {
        stamped.add(signal);
      }
      return decision;
    }, { prepend: true });
    const handle = await runtime.createAgent({
      sessionId: 'empty-clock-probe',
      adapter: { failures: 0, maxRetries: 5, emptyWhen: emptyUntilClockChanges },
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 2);
    assert.ok(!JSON.stringify(state.requests[0]!.messages).includes(marker));
    assert.ok(JSON.stringify(state.requests[1]!.messages).includes(marker));
    assert.equal(events(state, 'step/start').length, 1);
    assert.equal(events(state, 'llm/retry').length, 1);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'completed');
  } finally { await runtime.dispose(); }
});

test('opt-in clocks do not prevent Goal disarm or exceed native exhaustion', async t => {
  let now = 1893456000000;
  t.mock.method(Date, 'now', () => now);
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
  try {
    const { ctx } = runtime;
    await ctx.plugin((await load<any>('dsh-goal')).default).await();
    const handle = await runtime.createAgent({
      sessionId: 'refresh-clock-exhaustion',
      adapter: { failures: 0, maxRetries: 5, emptyWhen: () => { now++; return true; } },
    });
    const goal = ctx.goals.create(handle.agent, { objective: 'Offline refresh exhaustion' });
    await ctx.plugin(await load('dsh-goal-round-driver')).await();
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 6);
    assert.equal(events(state, 'step/start').length, 1);
    assert.equal(events(state, 'user/message').filter(e => e.data.source.kind === 'runtime-context' &&
      JSON.stringify(e).includes('Current time reported by the harness: ')).length, 5);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'error');
    const stopped = ctx.goals.get(handle.agent);
    assert.equal(stopped.phase, 'active');
    assert.equal(stopped.activation, 'disarmed');
    assert.equal(stopped.revision, goal.revision);
  } finally { await runtime.dispose(); }
});

test('Responses replay signature separates missing and empty output_item.done, not an empty or nonempty terminal snapshot', { timeout: 5000 }, async t => {
  const origin = 'https://empty-response-fixture.invalid';
  const provider = 'responses-fixture';
  const model = 'fixture-model';
  const key = 'EXTRAS_TEST_ONLY_RESPONSES_KEY';
  const before = process.env[key];
  process.env[key] = 'offline-test-key';
  t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  const runtime = await createRuntime({ retry: false });
  t.after(() => runtime.dispose());
  await runtime.ctx.plugin(await load('dsh-llm-pi-ai'), { providers: { [provider]: {
    api: 'openai-responses', apiKeyEnv: key, baseURL: origin + '/v1', models: [{ id: model }],
  } } }).await();

  const answer = 'Visible fixture answer';
  const item = (text: string) => ({ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed',
    phase: 'final_answer', content: [{ type: 'output_text', text, annotations: [] }] });
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'opaque-fixture' };
  const cases = [
    { name: 'missing-done', done: undefined, terminal: answer },
    { name: 'done-empty-terminal-text', done: '', terminal: answer },
    { name: 'done-empty-terminal-empty', done: '', terminal: '' },
    { name: 'done-text', done: answer, terminal: answer },
  ];
  let current = cases[0]!;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.href, origin + '/v1/responses', 'offline stub refuses any other URL');
    requests++;
    const wire = [
      { type: 'response.output_item.added', output_index: 0, item: reasoning },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.added', output_index: 1, item: { ...item(''), status: 'in_progress', content: [] } },
      ...(current.done === undefined ? [] : [{ type: 'response.output_item.done', output_index: 1, item: item(current.done) }]),
      { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [reasoning, item(current.terminal)],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, output_tokens_details: { reasoning_tokens: 5 } } } },
    ];
    return new Response(wire.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  });

  for (const fixture of cases) {
    current = fixture;
    const handle = await runtime.ctx.agents.create({
      sessionId: `responses-final-text-${fixture.name}`, agentOptions: { provider, model },
    });
    try {
      await runTurn(handle);
      const log = handle.agent.session.snapshotEvents();
      const stop = log.find((event: any) => event.type === 'turn/end').data.reason;
      if (fixture.done === answer) {
        assert.equal(stop.kind, 'completed');
        const response = log.find((event: any) => event.type === 'assistant/message');
        assert.ok(JSON.stringify(response.data.message.content).includes(answer));
      } else {
        assert.equal(stop.error?.code, 'EMPTY_RESPONSE');
        const attempt = log.find((event: any) => event.type === 'assistant/attempt');
        const chunks = attemptChunks(attempt);
        const finish = chunks.at(-1);
        assert.equal(finish.reason.failure.code, 'EMPTY_RESPONSE');
        assert.equal(finish.replayState.response.stopReason, 'stop');
        assert.equal(chunks.find(chunk => chunk.type === 'usage').usage.outputTokens, 5);
        const text = finish.replayState.blocks.find((block: any) => block.type === 'text');
        if (fixture.done === undefined) {
          assert.equal(text?.textSignature, undefined);
        } else {
          assert.deepEqual(JSON.parse(text.textSignature), { v: 1, id: 'msg_fixture', phase: 'final_answer' });
          assert.ok(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text === ''));
        }
      }
    } finally { await handle.dispose(); }
  }
  assert.equal(requests, cases.length);
});
