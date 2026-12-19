/** Offline feasibility check only. No registered production middleware or provider. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime, load, runTurn } from './runtime.ts';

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

test('Responses wire: one late refresh under native retry keeps the tool result and persists a snapshot', { timeout: 10000 }, async t => {
  const provider = 'offline-responses';
  const origin = 'https://empty-wire.invalid';
  const key = 'EXTRAS_TEST_ONLY_WIRE_KEY';
  const saved = process.env[key];
  process.env[key] = 'offline-test-key';
  t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  const runtime = await createRuntime();
  t.after(() => runtime.dispose());
  const { ctx } = runtime;
  await ctx.plugin(await load('dsh-llm-pi-ai'), { providers: { [provider]: {
    api: 'openai-responses', apiKeyEnv: key, baseURL: origin + '/v1', models: [{ id: 'fixture' }],
    retryPolicy: { mode: 'normal', maxRetries: 5, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  } } }).await();
  let executions = 0;
  const tool = 'count_once';
  ctx.tools.register({ name: tool, description: 'Count tool executions.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'integer' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    async execute() { return ++executions; },
  });

  // Model-independent probe: observe the wire and the durable history, not recovery probability.
  const marker = 'Retry sample: 2030-01-01T00:00:01Z';
  const states = new WeakMap<object, { turn: number; step: number; consecutive: number }>();
  ctx.systemPrompt.context({
    name: 'offline-late-clock', order: 999,
    text: ({ agent }: any) => (states.get(agent)?.consecutive ?? 0) >= 4 ? marker : '',
  });
  ctx.on('agent/request-error', async ({ agent, turn, step, signal, failure }: any, next: () => Promise<any>) => {
    const decision = await next();
    if (decision?.kind === 'retry' && !signal.aborted && failure.code === 'EMPTY_RESPONSE') {
      const old = states.get(agent);
      const consecutive = old?.turn === turn && old?.step === step ? old!.consecutive + 1 : 1;
      states.set(agent, { turn, step, consecutive });
    } else states.delete(agent);
    return decision;
  }, { prepend: true });
  ctx.on('session/event', (session: any, event: any) => {
    if (event.type === 'step/end') states.delete(ctx.agents.get(session.id));
  });

  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, origin + '/v1/responses');
    requests.push(await request.json());
    if (requests.length === 1) {
      return streamResponse({ type: 'function_call', id: 'fc_probe', call_id: 'call_probe', name: tool, arguments: '{}' });
    }
    return streamResponse(message(requests.length <= 7 ? '' : 'Later turn.'));
  });
  const handle = await ctx.agents.create({ sessionId: 'wire-probe', agentOptions: { provider, model: 'fixture' } });
  try {
    await runTurn(handle, 'Use the counting tool once.');
    const log = handle.agent.session.snapshotEvents();
    const ended = log.filter((e: any) => e.type === 'turn/end');
    assert.equal(ended.length, 1);
    assert.equal(ended[0].data.reason.error?.code, 'EMPTY_RESPONSE', JSON.stringify(ended[0].data.reason));
    assert.equal(executions, 1);
    assert.equal(requests.length, 7);
    assert.equal(log.filter((e: any) => e.type === 'llm/retry').length, 5);
    const base = requests[1].input;
    assert.equal(base.at(-1).type, 'function_call_output');
    for (const req of requests.slice(2, 5)) assert.deepEqual(req.input, base);
    const changed = requests[5].input;
    assert.deepEqual(changed.slice(0, base.length), base);
    assert.equal(changed.length, base.length + 1);
    assert.ok(JSON.stringify(changed.at(-1)).includes(marker));
    assert.deepEqual(requests[6].input, changed);
    await runTurn(handle, 'New human turn.');
    assert.equal(requests.length, 8);
    assert.equal(executions, 1);
    const next = requests[7].input;
    assert.ok(JSON.stringify(next).includes(marker));
    assert.ok(JSON.stringify(next).includes('Earlier runtime-context snapshots no longer apply'));
    const snapshots = handle.agent.session.snapshotEvents().filter((e: any) =>
      e.type === 'user/message' && e.data.source.kind === 'runtime-context');
    assert.equal(snapshots.length, 2);
    assert.deepEqual(snapshots.map((e: any) => e.data.source.sections.length), [1, 0]);
  } finally { await handle.dispose(); }
});
