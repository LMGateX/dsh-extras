import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { apply } from '../../src/modules/compact-context/index.ts';
import { makeSession } from '../modules/compact-context/helpers.ts';

function longHistory(dense = false, oversized = false) {
  const session = makeSession();
  let generation = 0;
  let reads = 0;
  const surface = Object.getOwnPropertyDescriptor(session, 'surface')!.get!;
  const huge = oversized ? Array.from({ length: 1_000_002 }, (_, i) => i) : undefined;
  Object.defineProperty(session, 'surface', { value: {
    get nodes() { return huge ?? surface().nodes; },
    get contentGeneration() { return generation; },
  } });
  const eventAt = session.eventAt;
  session.eventAt = (seq: number) => { reads++; return eventAt(oversized && seq > 0 ? 1 : seq); };
  session.append('system/message', {});
  for (let i = 0; i < 70_000; i++) {
    if (!dense) session.append('user/message', {});
    else if (i % 2) session.append('tool/result', {});
    else session.append('assistant/message', { message: { content: [{ type: 'tool-call' }] } });
  }
  session.append('assistant/message', { message: { content: [{ type: 'tool-call' }, { type: 'tool-call' }] } });
  session.append('tool/result', {});
  session.append('tool/result', {});
  const ranges: number[][] = [];
  const controller = new AbortController();
  const cleanups: Array<() => void | Promise<void>> = [];
  type Tool = { execute(args: object, exec: object): Promise<{ ok: boolean }> };
  let tool!: Tool;
  const ctx = {
    tools: { register(definition: Tool) { tool = definition; } },
    effect(task: () => () => void | Promise<void>) { cleanups.push(task()); },
    get() { return undefined; },
    compaction: {
      config: { auto: true, thresholdRatio: 0.8, headroomTokens: 100, retainTail: true, retainTokens: 1,
        maxTokens: 100, minSummaryTokens: 100, summarizationProvider: '', summarizationModel: '' },
      async compactIfNeeded() { return null; },
      async compactRegion(start: number, end: number) { ranges.push([start, end]); return {}; },
    },
    llm: { async resolveModelInfo() { return { context: { contextWindow: 200_000 } }; } },
    tokenMeter: { measure() {
      return { nodes: session.surface.nodes.map((seq: number) => ({ seq, tokens: 1, heuristicTokens: 1 })) };
    } },
  };
  apply(ctx as unknown as Context, { guidance: false, statusTool: false });
  const agent = { session, options: { provider: 'fixture', model: 'fixture' } };
  return { ranges, session, reads: () => reads, rewrite: () => generation++,
    rebind: () => { ctx.compaction = { ...ctx.compaction }; },
    changeModel: () => { agent.options.model = 'different'; },
    dispose: async () => { for (const cleanup of cleanups.reverse()) await cleanup(); },
    execute: () => tool.execute({}, { agent, signal: controller.signal }) };
}

test('disposing compact_context during long selection prevents stale native submission', async () => {
  const history = longHistory();
  const pending = history.execute();
  setImmediate(history.dispose);
  assert.equal((await pending).ok, false);
  assert.deepEqual(history.ranges, []);
});

test('replacing the engine during long selection does not reuse the old policy', async t => {
  const history = longHistory();
  t.after(history.dispose);
  const pending = history.execute();
  setImmediate(history.rebind);
  assert.equal((await pending).ok, false);
  assert.deepEqual(history.ranges, []);
});

test('long selection retains parallel results, reuses balanced history on append and invalidates on rewrite', async t => {
  const history = longHistory();
  t.after(history.dispose);
  assert.equal((await history.execute()).ok, true);
  assert.deepEqual(history.ranges, [[1, 70_000]]);
  const before = history.reads();
  history.session.append('user/message', {});
  assert.equal((await history.execute()).ok, true);
  assert.deepEqual(history.ranges[1], [1, 70_000], 'appending input leaves the tool results unread');
  assert.ok(history.reads() - before < 10, 'append only reads the head and new pairing group');
  history.rewrite();
  const again = history.reads();
  assert.equal((await history.execute()).ok, true);
  assert.ok(history.reads() - again > 70_000);
});

test('a model change before long selection completes invalidates the routed policy', async t => {
  const history = longHistory(true);
  t.after(history.dispose);
  const pending = history.execute();
  setImmediate(history.changeModel);
  assert.equal((await pending).ok, false);
  assert.deepEqual(history.ranges, []);
});

test('a dense history yields one balanced native submission without a second event scan', async t => {
  const history = longHistory(true);
  t.after(history.dispose);
  assert.equal((await history.execute()).ok, true);
  assert.deepEqual(history.ranges, [[1, 70_000]]);
  assert.ok(history.reads() <= 70_008);
});

test('a new surface generation invalidates pending work even with unchanged sequence numbers', async t => {
  const history = longHistory();
  t.after(history.dispose);
  const pending = history.execute();
  setImmediate(history.rewrite);
  assert.equal((await pending).ok, false);
  assert.deepEqual(history.ranges, []);
});

test('a selection beyond the transfer cap still yields to disposal while reading events', async () => {
  const history = longHistory(false, true);
  const pending = history.execute();
  setImmediate(history.dispose);
  assert.equal((await pending).ok, false);
  assert.deepEqual(history.ranges, []);
  assert.ok(history.reads() < 10_000);
});
