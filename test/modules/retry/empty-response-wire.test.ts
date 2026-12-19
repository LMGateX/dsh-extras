/** Offline Responses integration through the shipped plugin and native retry. */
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

test('Responses wire: each approved empty retry appends only fresh time without repeating the tool', { timeout: 10000 }, async t => {
  const provider = 'offline-responses';
  const origin = 'https://empty-wire.invalid';
  const key = 'EXTRAS_TEST_ONLY_WIRE_KEY';
  const saved = process.env[key];
  process.env[key] = 'offline-test-key';
  t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  const runtime = await createRuntime({ config: { refreshTimeOnRetry: true } });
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
  const time = (n: number) => `Current time reported by DeepSeek Harness: 2030-01-01T00:00:0${n}.000Z`;
  let now = Date.parse('2030-01-01T00:00:00Z');
  t.mock.method(Date, 'now', () => now);

  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, origin + '/v1/responses');
    requests.push(await request.json());
    if (requests.length === 1) {
      return streamResponse({ type: 'function_call', id: 'fc_probe', call_id: 'call_probe', name: tool, arguments: '{}' });
    }
    now = Date.parse('2030-01-01T00:00:00Z') + (requests.length - 1) * 1000;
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
    for (let i = 1; i <= 5; i++) {
      const previous = requests[i].input;
      const changed = requests[i + 1].input;
      assert.deepEqual(changed.slice(0, previous.length), previous);
      assert.equal(changed.length, previous.length + 1);
      assert.ok(JSON.stringify(changed.at(-1)).includes(time(i)));
      for (let j = 1; j < i; j++) assert.ok(!JSON.stringify(changed.at(-1)).includes(time(j)));
    }
    assert.ok(!JSON.stringify(requests[1]).includes('Current time reported by DeepSeek Harness'));
    await runTurn(handle, 'New human turn.');
    assert.equal(requests.length, 8);
    assert.equal(executions, 1);
    const next = requests[7].input;
    assert.ok(JSON.stringify(next).includes(time(5)));
    assert.ok(JSON.stringify(next).includes('Earlier runtime-context snapshots no longer apply'));
    const snapshots = handle.agent.session.snapshotEvents().filter((e: any) =>
      e.type === 'user/message' && e.data.source.kind === 'runtime-context');
    assert.equal(snapshots.length, 6);
    assert.deepEqual(snapshots.map((e: any) => e.data.source.sections.length), [1, 1, 1, 1, 1, 0]);
  } finally { await handle.dispose(); }
});
