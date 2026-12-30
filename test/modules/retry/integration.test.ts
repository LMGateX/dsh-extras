/**
 * Integration tests against the built plugin, real Cordis, the real agent loop, the
 * real official retry executor, and real in-process subagent providers. Every model
 * call is served by the offline mock adapter from runtime.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  attemptChunks, createRuntime, events, llm, load, PARTIAL, provider, runTurn, runtimeVersion, startChild,
  type Runtime,
} from './runtime.ts';

interface InjectedFailure { code: string; message: string; status?: number }

/** Wait for one child session to settle, using the public subagent lifecycle event. */
function waitForSubagentEnd(ctx: any, childId: string) {
  const completion = Promise.withResolvers<{ stopReason: string }>();
  const remove = ctx.on('subagent/end', (info: { id: string; stopReason: string }) => {
    if (info.id === childId) { remove(); completion.resolve(info); }
  });
  return { promise: completion.promise, dispose: remove };
}

/** Run one agent turn against an injected failure and assert the shared invariants. */
async function faultCase(
  failure: InjectedFailure | Error,
  options: {
    config?: Record<string, unknown>;
    product?: boolean;
    retry?: boolean;
    adapter?: Record<string, unknown>;
    expectRetry?: boolean;
    expectedCode?: string;
  } = {},
) {
  const { config, product = true, retry = true, adapter, expectRetry = true, expectedCode = 'TRANSPORT' } = options;
  const runtime = await createRuntime({
    ...(config === undefined ? {} : { config }), product, retry,
  });
  try {
    const handle = await runtime.createAgent({ sessionId: 'fault-case', adapter: { failure, ...adapter } });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, expectRetry ? 2 : 1);
    assert.equal(events(state, 'llm/retry').length, expectRetry ? 1 : 0);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, expectRetry ? 'completed' : 'error');
    const chunks = attemptChunks(events(state, 'assistant/attempt')[0]);
    const terminal = chunks.at(-1).reason.failure;
    assert.equal(terminal.code, expectedCode);
    const message = failure instanceof Error ? failure.message : failure.message;
    assert.equal(terminal.message, message);
    assert(!JSON.stringify(handle.agent.session.deriveMessages()).includes(PARTIAL));
    if (expectRetry) assert.deepEqual(state.requests[0]!.messages, state.requests[1]!.messages);
    return state;
  } finally { await runtime.dispose(); }
}

test('package manifest declares the installed DSH version compatible', async (t) => {
  const appBoot = await load<any>('dsh-app-boot');
  const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  const issue = appBoot.evaluatePluginCompatibility(manifest, {}, runtimeVersion);
  assert.equal(issue, undefined, issue === undefined ? '' : JSON.stringify(issue));
  t.diagnostic('Manifest accepts DSH ' + runtimeVersion);
});

test('main agent retries the failed request in the same step with clean history', { timeout: 10000 }, async (t) => {
  // Never print the resolved local path: test logs are often published.
  t.diagnostic('Installed DSH ' + runtimeVersion + ' resolved from the configured runtime root');
  const runtime = await createRuntime();
  try {
    const handle = await runtime.createAgent({
      sessionId: 'main-tracer',
      adapter: { failure: { code: 'PI_AI_ERROR', message: 'Error Code upstream_stream_read_error: Upstream response stream was interrupted' } },
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 2);
    assert(state.requests.every((request) => request.frozen));
    const starts = state.frames.filter((frame) => frame.type === 'start');
    assert.equal(starts.length, 2);
    assert.equal(starts[0].turn, starts[1].turn);
    assert.equal(starts[0].step, starts[1].step);
    assert(state.frames.some((frame) => frame.type === 'chunk' && frame.chunk.text === PARTIAL));
    assert.deepEqual(state.requests[1]!.messages, state.requests[0]!.messages);
    assert.equal(events(state, 'step/start').length, 1);
    assert.equal(events(state, 'llm/retry').length, 1);
    assert.equal(events(state, 'llm/retry-started').length, 1);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'completed');
    const attempt = events(state, 'assistant/attempt')[0];
    assert(attemptChunks(attempt).some((chunk) => chunk.text === PARTIAL));
    assert.equal(attemptChunks(attempt).at(-1).reason.failure.code, 'TRANSPORT');
    assert(!JSON.stringify(handle.agent.session.deriveMessages()).includes(PARTIAL));
  } finally { await runtime.dispose(); }
});

for (const raw of ['upstream_stream_read_error', 'stream_timeout', 'stream error']) {
  test('default raw code retries: ' + raw, { timeout: 10000 }, async () => {
    await faultCase({ code: raw, message: 'Provider description is deliberately unrelated to eligibility' });
  });
  test('PI_AI_ERROR outer marker retries independent of description: ' + raw, { timeout: 10000 }, async () => {
    for (const message of ['Error Code ' + raw + ': New upstream wording', raw + ': Completely changed detail', raw]) {
      await faultCase({ code: 'PI_AI_ERROR', message });
    }
  });
}

test('plain adapter Error is normalized to UNKNOWN and then retried by the real stream seam', { timeout: 10000 }, async () => {
  await faultCase(new Error('Error Code upstream_stream_read_error: actual adapter throw'));
});

test('adapter LlmError STREAM_CLOSED fixture is normalized and retried', { timeout: 10000 }, async () => {
  await faultCase(new llm.LlmError('stream_timeout: adapter closed fixture', 'STREAM_CLOSED'));
});

test('plain native STREAM_CLOSED retains its code and follows configured native policy', async () => {
  const failure = new llm.LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED');
  const config = { errorCodes: ['STREAM_CLOSED'] };
  await faultCase(failure, { config, expectRetry: false, expectedCode: 'STREAM_CLOSED' });
  await faultCase(failure, { config, adapter: { retryableCodes: ['STREAM_CLOSED'] }, expectedCode: 'STREAM_CLOSED' });
});

test('custom errorCodes replace defaults and providers scope the classification', { timeout: 10000 }, async () => {
  const custom = { code: 'PI_AI_ERROR', message: 'Error Code custom_stream_fault: description' };
  await faultCase(custom, { config: { errorCodes: ['custom_stream_fault'], providers: [provider] } });
  await faultCase(custom, {
    config: { errorCodes: ['custom_stream_fault'], providers: ['another-provider'] },
    expectRetry: false, expectedCode: 'PI_AI_ERROR',
  });
  await faultCase({ code: 'stream_timeout', message: 'stream_timeout' }, {
    config: { errorCodes: ['custom_stream_fault'] }, expectRetry: false, expectedCode: 'stream_timeout',
  });
  await faultCase({ code: 'stream_timeout', message: 'stream_timeout' }, {
    config: { errorCodes: [] }, expectRetry: false, expectedCode: 'stream_timeout',
  });
});

for (const fixture of [
  { code: 'PI_AI_ERROR', message: 'ordinary application failure' },
  { code: 'PI_AI_ERROR', message: 'Documentation quotes Error Code stream_timeout: as an example' },
  { code: 'UNKNOWN', message: 'A diagnostic references upstream_stream_read_error but is not that failure' },
  { code: 'STREAM_CLOSED', message: 'A quoted "stream error" should not match' },
  { code: 'UNRELATED', message: 'Error Code stream_timeout: not an allowed carrier' },
  { code: 'AUTH', message: 'Error Code stream_timeout: authentication stays permanent' },
  { code: 'QUOTA', message: 'Error Code stream_timeout: quota stays permanent' },
  { code: 'INVALID_REQUEST', message: 'Error Code stream_timeout: invalid request stays permanent' },
  { code: 'PI_AI_ERROR', message: 'stream_timeout: unauthorized', status: 401 },
]) {
  test('ordinary/reference/permanent failure passes through: ' + fixture.code + ' / ' + fixture.message,
    { timeout: 10000 }, async () => {
      await faultCase(fixture, { expectRetry: false, expectedCode: fixture.code });
    });
}

test('native retry cannot opt deterministic unsupported reasoning effort into transient retries', async () => {
  await faultCase({ code: 'UNSUPPORTED_REASONING_EFFORT', message: 'stream_timeout: unsupported effort' }, {
    config: { errorCodes: ['UNSUPPORTED_REASONING_EFFORT'] }, expectRetry: false, expectedCode: 'UNSUPPORTED_REASONING_EFFORT',
  });
});

for (const code of ['ACCOUNT_SIGN_IN_REQUIRED','ACCOUNT_TOKEN_INVALID','CLIENT_UPGRADE_REQUIRED','MODEL_UNSUPPORTED','INVALID_MODEL_CONTEXT','INVALID_REPLAY_STATE','REQUEST_EXTENSION','REQUEST_HEADERS','UNSUPPORTED_OPTION']) {
  test('rc2 native LlmError keeps permanent code and one dispatch: '+code, async()=>{
    await faultCase(new llm.LlmError('stream_timeout: permanent native failure',code), {
      config:{errorCodes:[code,'stream_timeout']},expectRetry:false,expectedCode:code,
    });
  });
}

test('plain thrown ordinary Error remains UNKNOWN without retry', { timeout: 10000 }, async () => {
  await faultCase(new Error('This merely mentions stream_timeout in documentation'), {
    expectRetry: false, expectedCode: 'UNKNOWN',
  });
});

test('native content refusal keeps its permanent code and one dispatch under normal retry', { timeout: 10000 }, async () => {
  await faultCase(new llm.LlmError('DeepSeek refused to answer under its content safety review: stream_timeout', 'CONTENT_REFUSED'), {
    config: { errorCodes: ['CONTENT_REFUSED', 'stream_timeout'] },
    expectRetry: false,
    expectedCode: 'CONTENT_REFUSED',
  });
});

test('invalid tool arguments keep native retry policy and failure identity', async () => {
  const code = 'INVALID_TOOL_ARGUMENTS';
  const failure = { code, message: 'Error Code stream_timeout: deliberately misleading detail' };
  await faultCase(failure, { config: { errorCodes: [code, 'stream_timeout'] }, expectedCode: code });
  await faultCase(failure, { retry: false, config: { errorCodes: [code] }, expectedCode: code, expectRetry: false });
});

test('published DeepSeek adapter rejects malformed tool arguments before a native retry executes the tool once', async t => {
  const origin = 'https://retry-fixture.invalid';
  const tool = 'integration_once';
  const malformed = '{"value": "INVALID_ATTEMPT"';
  const requests: any[] = [];
  const start = { type: 'message_start', message: { id: 'mock-response', model: 'deepseek-v4-flash', usage: { input_tokens: 3, output_tokens: 0 } } };
  function responseEvents(reason: string, block: object, delta: object) {
    return [start,
      { type: 'content_block_start', index: 0, content_block: block },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 2 } },
      { type: 'message_stop' }];
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, origin, 'offline stub refuses every other origin');
    assert.equal(init.method, 'POST');
    requests.push(JSON.parse(String(init.body)));
    assert.ok(requests.length <= 3, 'no additional request executor');
    const events = requests.length < 3
      ? responseEvents('tool_use', { type: 'tool_use', id: 'probe-call', name: tool, input: {} },
        { type: 'input_json_delta', partial_json: requests.length === 1 ? malformed : '{}' })
      : responseEvents('end_turn', { type: 'text', text: '' }, { type: 'text_delta', text: 'Counted once.' });
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const runtime = await createRuntime({ config: { errorCodes: ['INVALID_TOOL_ARGUMENTS'] } });
  t.after(() => runtime.dispose());
  const { DeepSeekAdapter, resolveAdapterOptions } = await load<any>('dsh-llm-deepseek');
  const options = resolveAdapterOptions({ baseURL: origin,
    retryPolicy: { mode: 'normal', backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } } });
  runtime.ctx.llm.registerAdapter(['native-retry-probe'], new DeepSeekAdapter({
    options: () => options, resolveUserId: () => 'offline-user', resolveAuth: async () => ({ headers: {} }),
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  }));
  let executions = 0;
  runtime.ctx.tools.register({ name: tool, description: 'Count local executions.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'integer' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    async execute() { return ++executions; },
  });
  const handle = await runtime.ctx.agents.create({ sessionId: 'native-invalid-tool-arguments',
    agentOptions: { provider: 'native-retry-probe', model: 'deepseek-flash' } });
  try {
    await runTurn(handle, 'Count one local execution.');
    const events = handle.agent.session.snapshotEvents();
    assert.equal(requests.length, 3, JSON.stringify(events.filter((event: any) => event.type === 'turn/end')));
    assert.deepEqual(requests[1].messages, requests[0].messages, 'native retry resends clean history');
    assert.ok(!JSON.stringify(requests).includes('INVALID_ATTEMPT'));
    assert.equal(executions, 1);
    assert.equal(events.filter((event: any) => event.type === 'tool/result').length, 1);
    const retries = events.filter((event: any) => event.type === 'llm/retry');
    assert.deepEqual(retries.map((event: any) => event.data.failure.code), ['INVALID_TOOL_ARGUMENTS']);
    assert.match(retries[0].data.failure.message, /INVALID_ATTEMPT/);
    assert.equal(events.find((event: any) => event.type === 'turn/end')?.data.reason.kind, 'completed');
  } finally { await handle.dispose(); }
});

test('published pi-ai keeps bare HTTP 413 separate from provider-identified context overflow', async t => {
  const origin = 'https://pi-retry-fixture.invalid';
  const route = 'pi-retry-probe';
  const model = 'gemini-test';
  const key = 'EXTRAS_TEST_ONLY_PI_413_KEY';
  const previous = process.env[key];
  process.env[key] = 'offline-test-key';
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  const runtime = await createRuntime({ config: { errorCodes: ['INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'stream_timeout'] } });
  t.after(() => runtime.dispose());
  const pi = await load<any>('dsh-llm-pi-ai');
  await runtime.ctx.plugin(pi, { providers: { [route]: {
    api: 'google-generative-ai', apiKeyEnv: key, baseURL: origin + '/v1beta', models: [{ id: model }],
    retryPolicy: { mode: 'normal', backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  } } }).await();
  for (const [index, [message, code]] of [
    ['body rejected', 'INVALID_REQUEST'],
    ['Maximum context window exceeded', 'CONTEXT_WINDOW_EXCEEDED'],
  ].entries()) {
    let requests = 0;
    const fetch = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, origin, 'offline stub refuses every other origin');
      assert.match(url.pathname, /gemini-test:streamGenerateContent$/);
      requests++;
      return Response.json({ error: { message } }, { status: 413 });
    });
    try {
      const handle = await runtime.ctx.agents.create({ sessionId: `pi-fixture-${index}`, agentOptions: { provider: route, model } });
      try {
        await runTurn(handle, 'Synthetic provider payload probe.');
        const events = handle.agent.session.snapshotEvents();
        const terminal = events.find((event: any) => event.type === 'turn/end')?.data.reason;
        assert.equal(requests, 1, JSON.stringify(terminal));
        assert.equal(terminal.kind, 'error');
        assert.equal(terminal.error.code, code);
        const attempt = events.find((event: any) => event.type === 'assistant/attempt');
        const failure = attemptChunks(attempt).at(-1).reason.failure;
        assert.equal(failure.code, code);
        assert.equal(failure.status, 413);
        assert.equal(events.filter((event: any) => event.type === 'llm/retry').length, 0);
      } finally { await handle.dispose(); }
    } finally { fetch.mock.restore(); }
  }
});

for (const code of ['TIMEOUT', 'TRANSPORT', 'RATE_LIMIT', 'SERVER', 'EMPTY_RESPONSE']) {
  test('existing official retry code is preserved: ' + code, { timeout: 10000 }, async () => {
    await faultCase({ code, message: 'Error Code stream_timeout: description' }, { expectRetry: true, expectedCode: code });
  });
}

test('an empty completed response is retried as EMPTY_RESPONSE and recovers in the same step', { timeout: 10000 }, async () => {
  const runtime = await createRuntime();
  try {
    const handle = await runtime.createAgent({
      sessionId: 'empty-response',
      adapter: { failures: 0, emptyFirst: true },
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 2);
    assert.deepEqual(state.requests[1]!.messages, state.requests[0]!.messages);
    const retries = events(state, 'llm/retry');
    assert.equal(retries.length, 1);
    assert.equal(retries[0]!.data.failure.code, 'EMPTY_RESPONSE');
    assert.equal(events(state, 'llm/retry-started').length, 1);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'completed');
    const attempt = events(state, 'assistant/attempt')[0];
    assert.equal(attemptChunks(attempt).at(-1).reason.failure.code, 'EMPTY_RESPONSE');
    assert(!JSON.stringify(handle.agent.session.deriveMessages()).includes('EMPTY_RESPONSE'));
  } finally { await runtime.dispose(); }
});

test('the empty-response rule is inert when its setting is off', { timeout: 10000 }, async () => {
  const runtime = await createRuntime({ config: { retryEmptyResponse: false } });
  try {
    const handle = await runtime.createAgent({
      sessionId: 'empty-response-off',
      adapter: { failures: 0, emptyFirst: true },
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 1);
    assert.equal(events(state, 'llm/retry').length, 0);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'completed');
    assert.equal(events(state, 'assistant/attempt').length, 0);
  } finally { await runtime.dispose(); }
});

test('product does not own a retry loop: without official retry there is no redispatch', { timeout: 10000 }, async () => {
  await faultCase({ code: 'stream_timeout', message: 'stream_timeout' }, { retry: false, expectRetry: false });
});

test('official retry alone does not treat provider raw codes as retryable', { timeout: 10000 }, async () => {
  await faultCase({ code: 'stream_timeout', message: 'stream_timeout' }, { product: false, expectRetry: false, expectedCode: 'stream_timeout' });
});

test('official maxRetries=2 exhausts after exactly three adapter calls in one step', { timeout: 10000 }, async () => {
  const runtime = await createRuntime();
  try {
    const handle = await runtime.createAgent({
      sessionId: 'budget',
      adapter: { failure: { code: 'stream_timeout', message: 'stream_timeout: repeated failure' }, failures: Infinity, maxRetries: 2 },
    });
    const state = await runTurn(handle);
    assert.equal(state.requests.length, 3);
    assert.equal(events(state, 'llm/retry').length, 2);
    assert.deepEqual(events(state, 'llm/retry').map((event) => event.data.retry), [1, 2]);
    assert(events(state, 'llm/retry').every((event) => event.data.maxRetries === 2 && event.data.delayMs === 1));
    assert.equal(new Set(events(state, 'llm/retry').map((event) => event.data.retryId)).size, 1);
    assert.equal(events(state, 'assistant/attempt').length, 3);
    assert.equal(events(state, 'step/start').length, 1);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'error');
    assert.deepEqual(state.requests[1]!.messages, state.requests[0]!.messages);
    assert.deepEqual(state.requests[2]!.messages, state.requests[0]!.messages);
    assert(!JSON.stringify(handle.agent.session.deriveMessages()).includes(PARTIAL));
  } finally { await runtime.dispose(); }
});

test('AbortSignal cancels official backoff without another adapter dispatch', { timeout: 10000 }, async () => {
  const runtime = await createRuntime();
  try {
    const handle = await runtime.createAgent({
      sessionId: 'cancel-backoff',
      adapter: { failure: { code: 'stream_timeout', message: 'stream_timeout' }, failures: Infinity, delayMs: 60000 },
    });
    let canceled = false;
    const remove = runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session.id === handle.agent.id && event.type === 'llm/retry') {
        // Schedule from the durable event, not a sleep: official retry enters its
        // cancellable wait before this microtask fires. No timer is substituted.
        queueMicrotask(() => { canceled = true; handle.agent.cancel({ kind: 'user' }); });
      }
    });
    try {
      const state = await runTurn(handle);
      assert(canceled);
      assert.equal(state.requests.length, 1);
      assert.equal(state.requests[0]!.signal?.aborted, true);
      assert.equal(events(state, 'llm/retry').length, 1);
      assert.equal(events(state, 'llm/retry')[0]!.data.delayMs, 60000);
      assert.equal(events(state, 'llm/retry-started').length, 0);
      assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'aborted');
    } finally { remove(); }
  } finally { await runtime.dispose(); }
});

test('disposing the native retry fiber cancels backoff without aborting the turn', { timeout: 10000 }, async () => {
  const runtime = await createRuntime({ retry: false, config: { refreshMode: 'time' } });
  try {
    const executor = runtime.ctx.plugin(await load('dsh-llm-retry'), {});
    await executor.await();
    const lifetime = executor.signal;
    const handle = await runtime.createAgent({
      sessionId: 'dispose-native-backoff',
      adapter: { emptyFirst: true, failures: 0, delayMs: 60000 },
    });
    const scheduled = Promise.withResolvers<void>();
    runtime.ctx.on('session/event', (session: any, event: any) => {
      if (session === handle.agent.session && event.type === 'llm/retry') scheduled.resolve();
    });
    const turn = runTurn(handle);
    await scheduled.promise;
    assert.equal(lifetime.aborted, false);
    const disposed = executor.dispose();
    assert.equal(lifetime.aborted, true);
    await disposed;
    const state = await turn;
    assert.equal(state.requests.length, 1);
    assert.equal(state.requests[0]!.signal?.aborted, false);
    assert.equal(events(state, 'llm/retry').length, 1);
    assert.equal(events(state, 'llm/retry-started').length, 0);
    const reason = events(state, 'turn/end').at(-1).data.reason;
    assert.equal(reason.kind, 'error');
    assert.equal(reason.error.code, 'EMPTY_RESPONSE');
  } finally { await runtime.dispose(); }
});

// These call the real public subagent service/providers, not model-facing
// dsh-tool-subagent (tool argument validation/UI dispatch is deliberately out of scope).
for (const kind of ['spawn', 'fork'] as const) {
  test('actual in-process ' + kind + ' child automatically reuses product and official retry',
    { timeout: 10000 }, async () => {
      const runtime = await createRuntime({ subagents: true });
      let run: any;
      try {
        const failure = new Error('Error Code upstream_stream_read_error: child adapter threw');
        // A seeded fork keeps the parent's recorded model selection on 0.2.2+, so
        // its child runs on the inherited route; a spawn honors its own route.
        const parent = await runtime.createAgent({
          sessionId: kind + '-parent',
          route: kind + '-parent-route',
          adapter: kind === 'fork' ? { failure, failures: [2] } : { failures: 0 },
        });
        await runTurn(parent, 'PARENT_CONTEXT_INHERITANCE_SENTINEL');
        const parentRetries = events(parent.state, 'llm/retry').length;
        const childRoute = kind + '-child-route';
        const state = kind === 'fork'
          ? parent.state
          : runtime.registerMock(childRoute, { failure });
        run = await startChild(runtime.ctx, {
          provider: kind,
          label: 'Real ' + kind + ' integration child',
          childId: kind + '-integration-child',
          signal: new AbortController().signal,
          request: {
            parent: parent.agent,
            prompt: [{ type: 'text', text: 'CHILD_DELEGATION_PROMPT' }],
            ...(kind === 'spawn' ? { agentOptions: { provider: childRoute, model: 'integration-model' } } : {}),
          },
        });
        const result = await run.result;
        assert.equal(result.stopReason, 'completed');
        assert.deepEqual(result.output, [{ type: 'text', text: 'RECOVERED_OK' }]);
        assert(run.local, 'Provider must publish an actual same-process child Agent');
        // A fork's parent turn occupies request 0; the child then fails and retries.
        const offset = kind === 'fork' ? 1 : 0;
        assert.equal(state.requests.length, offset + 2);
        assert.equal(events(state, 'llm/retry').length, 1);
        assert.equal(events(state, 'assistant/attempt').length, 1);
        assert.equal(events(state, 'step/start').length, kind === 'fork' ? 2 : 1);
        assert.deepEqual(state.requests[offset + 1]!.messages, state.requests[offset]!.messages);
        assert.equal(
          JSON.stringify(state.requests[offset]!.messages).includes('PARENT_CONTEXT_INHERITANCE_SENTINEL'),
          kind === 'fork',
        );
        assert(!JSON.stringify(state.requests).includes(PARTIAL));
        assert.equal(attemptChunks(events(state, 'assistant/attempt')[0]).at(-1).reason.failure.code, 'TRANSPORT');
        assert.equal(parentRetries, 0, 'The parent turn itself never retried');
      } finally {
        if (run) await run.dispose();
        await runtime.dispose();
      }
    });
}

test('parallel real children keep retry budget and failed partial history isolated', { timeout: 10000 }, async () => {
  const runtime = await createRuntime({ subagents: true });
  const runs: any[] = [];
  try {
    const parent = await runtime.createAgent({ sessionId: 'parallel-parent', route: 'parallel-parent-route', adapter: { failures: 0 } });
    const failure = { code: 'stream_timeout', message: 'stream_timeout: repeated child failure' };
    const noBudget = runtime.registerMock('child-no-budget', { failure, failures: Infinity, maxRetries: 0 });
    const twoBudget = runtime.registerMock('child-two-budget', { failure, failures: Infinity, maxRetries: 2 });
    const start = (route: string, sessionId: string) => startChild(runtime.ctx, {
      provider: 'spawn',
      label: sessionId,
      childId: sessionId,
      signal: new AbortController().signal,
      request: {
        parent: parent.agent,
        prompt: [{ type: 'text', text: 'child' }],
        agentOptions: { provider: route, model: 'integration-model' },
      },
    });
    runs.push(await start('child-no-budget', 'child-no-budget-session'));
    runs.push(await start('child-two-budget', 'child-two-budget-session'));
    const results = await Promise.all(runs.map((run) => run.result));
    assert.equal(results[0].stopReason, 'error');
    assert.equal(results[1].stopReason, 'error');
    assert.equal(noBudget.requests.length, 1);
    assert.equal(twoBudget.requests.length, 3);
    assert(!JSON.stringify(noBudget.requests).includes(PARTIAL));
    assert(!JSON.stringify(twoBudget.requests).includes(PARTIAL));
  } finally {
    for (const run of runs) await run.dispose();
    await runtime.dispose();
  }
});

test('real continuable child retries again after persisted settlement and public sendMessage cold resume', { timeout: 20000 }, async () => {
  const runtime = await createRuntime({ subagents: true, persistent: true });
  try {
    const parent = await runtime.createAgent({ sessionId: 'continuable-parent', route: 'continuable-parent-route', adapter: { failures: 0 } });
    const route = 'continuable-child-route';
    const state = runtime.registerMock(route, {
      failure: new llm.LlmError('stream error: continuable adapter closed fixture', 'STREAM_CLOSED'),
      failures: [1, 3],
      maxRetries: 1,
    });
    const childId = 'continuable-real-child';
    const firstEnd = waitForSubagentEnd(runtime.ctx, childId);
    const first = await startChild(runtime.ctx, {
      provider: 'spawn',
      label: 'Integration continuable child',
      childId,
      signal: new AbortController().signal,
      request: {
        parent: parent.agent,
        prompt: [{ type: 'text', text: 'CONTINUABLE_FIRST_PROMPT' }],
        agentOptions: { provider: route, model: 'integration-model' },
      },
    }, 'continuable');
    assert.equal(first.childId, childId);
    assert(first.messageId);
    assert.equal((await firstEnd.promise).stopReason, 'completed');
    assert.equal(state.requests.length, 2);
    assert.equal(runtime.ctx.agents.get(childId), undefined, 'First activation really settled and released its live Agent');
    const secondEnd = waitForSubagentEnd(runtime.ctx, childId);
    const messageId = await runtime.ctx.subagents.sendMessage(
      parent.agent,
      childId,
      [{ type: 'text', text: 'CONTINUABLE_SECOND_PROMPT' }],
      { signal: new AbortController().signal },
    );
    assert(messageId);
    assert.equal((await secondEnd.promise).stopReason, 'completed');
    assert.equal(state.requests.length, 4);
    assert.equal(events(state, 'assistant/attempt').length, 2);
    assert.equal(events(state, 'llm/retry').length, 2);
    assert.deepEqual(events(state, 'llm/retry').map((event) => event.data.retry), [1, 1], 'Retry budget resets on the next child turn');
    assert.equal(new Set(events(state, 'llm/retry').map((event) => event.data.retryId)).size, 2);
    assert.deepEqual(state.requests[1]!.messages, state.requests[0]!.messages);
  } finally { await runtime.dispose(); }
});

test('failed partial then successful retry tool-call executes the real tool exactly once', { timeout: 10000 }, async () => {
  const runtime = await createRuntime();
  try {
    let executions = 0;
    runtime.ctx.tools.register({
      name: 'integration_once',
      description: 'Counted tool with no external effects.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'integer' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
      async execute() { executions += 1; return executions; },
    });
    const handle = await runtime.createAgent({
      sessionId: 'tool-once',
      adapter: {
        failure: { code: 'stream_timeout', message: 'stream_timeout' },
        failures: [1],
        tool: 'integration_once',
      },
    });
    const state = await runTurn(handle, 'Call integration_once once.');
    assert.equal(executions, 1);
    assert.equal(events(state, 'tool/result').length, 1);
    assert.equal(events(state, 'step/start').length, 2);
    assert.equal(events(state, 'llm/retry').length, 1);
    assert.equal(events(state, 'turn/end').at(-1).data.reason.kind, 'completed');
    const toolMessage = state.requests[2]!.messages.find((message: any) => message.role === 'tool');
    assert(toolMessage, 'The tool result enters the next successful step');
    assert(!JSON.stringify(state.requests).includes(PARTIAL));
  } finally { await runtime.dispose(); }
});
