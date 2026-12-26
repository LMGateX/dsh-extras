// @ts-nocheck — regression port from the original JavaScript suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, Config, inject, name, resolveConfig } from '../../../src/modules/compact-context/index.ts';
import { buildConversation } from './helpers.ts';

/** Count full-surface measurements made through one harness. */
function countMeasures(harness) {
  const original = harness.ctx.tokenMeter.measure;
  const counter = { count: 0 };
  harness.ctx.tokenMeter.measure = (session) => {
    counter.count += 1;
    return original.call(harness.ctx.tokenMeter, session);
  };
  return counter;
}

function makeHarness({
  projected = 800,
  window = 1000,
  pressureContext = false,
  compactTool = true,
  statusTool = true,
  guidance = true,
  guidanceText = '',
  retryAttempts = 2,
  retryDelayMs = 0,
  ptcTimeoutMs = 0,
  ptcModelTimeouts = {},
  mutable = false,
  policy = { thresholdRatio: 0.8, retainTail: true, headroomTokens: 65536, retainRatio: 0.16, auto: true, modelPolicies: [] },
} = {}) {
  const session = buildConversation();
  const sections = [];
  const contexts = [];
  const calls = [];
  const tools = new Map();
  const ptcRuntime = {
    timeout: { defaultMs: 120000, maxMs: 600000 },
    resolve(request) {
      return { ...request, timeoutMs: request.timeoutMs === undefined ? 120000 : request.timeoutMs };
    },
  };
  const originalResolve = ptcRuntime.resolve;
  let compactionCount = 0;
  let current = { projected, window };
  let hidden = false;
  const listeners = new Map();
  const cleanups = [];

  const ctx = {
    effect(task) { const dispose = task(); if (typeof dispose === 'function') cleanups.push(dispose); },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) listener();
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => {
          if (tools.get(definition.name) === definition) tools.delete(definition.name);
        };
      },
      get(toolName) {
        return hidden ? undefined : tools.get(toolName);
      },
      hide() {
        hidden = true;
        for (const listener of listeners.get('tools/change') ?? []) listener();
      },
    },
    compaction: {
      config: { maxTokens: 100, minSummaryTokens: 100, summarizationProvider: '', summarizationModel: '', ...policy },
      async compactIfNeeded(agent, trigger, signal) {
        calls.push({ agent, trigger, signal });
        compactionCount += 1;
        current = { projected: 300, window };
        return {
          shadowedSeqs: [1, 2],
          shadowedTokenCount: 500,
        };
      },
      async compactRegion(start, end, agent, signal) {
        calls.push({ start, end, agent, signal, retention: true });
        compactionCount += 1;
        current = { projected: 300, window };
        return { shadowedSeqs: [start, end], shadowedTokenCount: 200 };
      },
    },
    tokenMeter: {
      measure(subject) {
        const nodes = subject.surface.nodes.map((seq) => ({ seq, tokens: 100, heuristicTokens: 100 }));
        return { nodes, surfaceTokens: nodes.length * 100, totalTokens: nodes.length * 100 };
      },
    },
    systemPrompt: {
      section(entry) {
        sections.push(entry);
        return () => {
          const index = sections.indexOf(entry);
          if (index >= 0) sections.splice(index, 1);
        };
      },
      context(entry) {
        contexts.push(entry);
        return () => {
          const index = contexts.indexOf(entry);
          if (index >= 0) contexts.splice(index, 1);
        };
      },
    },
    llm: {
      async resolveModelInfo() {
        return { context: { contextWindow: 200000 }, defaultMaxTokens: 10000 };
      },
    },
    ptcRuntime,
    get(service) {
      if (service !== 'sessionProjections') return undefined;
      return {
        getProjections(session, [key]) {
          return {
            asOfSeq: session.seq - 1,
            meta: { [key]: { registered: true, error: false, seq: session.seq - 1 } },
            values: {
              contextPressure: {
                projectedTokens: current.projected,
                contextWindow: current.window,
              },
              contextBreakdown: {
                systemTokens: 2000,
                toolsTokens: 6000,
                messageTokens: 72000,
              },
            },
          };
        },
      };
    },
  };

  const state = {
    pressureContext,
    compactTool,
    statusTool,
    guidance,
    guidanceText,
    notifyAtRatio: 0.25,
    pressureStep: 10,
    retryAttempts,
    retryDelayMs,
    ptcTimeoutMs,
    ptcModelTimeouts,
  };
  const rawConfig = mutable
    ? Object.fromEntries(Object.entries(state).map(([key, value]) => [key, { get: () => state[key] }]))
    : Config(state);
  apply(ctx, rawConfig);
  return {
    session,
    ctx,
    ptcRuntime,
    originalResolve,
    sections,
    contexts,
    calls,
    tools,
    state,
    rawConfig,
    dispose() { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); listeners.clear(); },
    tool(toolName = 'compact_context') {
      return tools.get(toolName);
    },
    hide() {
      ctx.tools.hide();
    },
    get count() {
      return compactionCount;
    },
  };
}

test('registers the expected plugin surface', () => {
  assert.equal(name, 'extras-compact-context');
  const defaults = resolveConfig(Config({}));
  assert.equal(defaults.compactTool, true);
  assert.equal(defaults.statusTool, false);
  assert.equal(defaults.guidance, false);
  assert.equal(defaults.pressureContext, false);
  assert.equal(defaults.retryAttempts, 2);
  assert.equal(defaults.retryDelayMs, 1000);
  assert.equal(defaults.ptcTimeoutMs, 0);
  assert.deepEqual(defaults.ptcModelTimeouts, {});
  // Reasoning is independent; tool-only dependencies belong to the child fiber.
  assert.deepEqual(inject, []);
  const harness = makeHarness();
  assert.equal(harness.tool('compact_context').name, 'compact_context');
  assert.equal(harness.tool('context_status').name, 'context_status');
  assert.equal(harness.sections.length, 1);
  assert.match(harness.sections[0].text({}), /## Context management/);
  assert.match(harness.sections[0].text({}), /compact_context/);
  // The automatic pressure line is off by default.
  assert.equal(harness.contexts.length, 0);
});

test('marks the settings form fields volatile for the web form', () => {
  const fields = [
    'compactTool',
    'statusTool',
    'guidance',
    'guidanceText',
    'pressureContext',
    'retryAttempts',
    'retryDelayMs',
    'ptcTimeoutMs',
    'ptcModelTimeouts',
  ];
  for (const key of fields) {
    assert.equal(Config.dict[key].meta.volatile, true, `${key} must be volatile`);
  }
  // These two are tuning knobs kept in the row YAML, not in the form.
  assert.equal(Config.dict.notifyAtRatio.meta.volatile, undefined);
  assert.equal(Config.dict.pressureStep.meta.volatile, undefined);
});

test('applies volatile settings changes without a restart', () => {
  const harness = makeHarness({ compactTool: true, statusTool: false, guidance: false, mutable: true });
  assert.ok(harness.tools.has('compact_context'));
  assert.equal(harness.tools.has('context_status'), false);
  assert.equal(harness.sections.length, 0);

  harness.state.compactTool = false;
  harness.ctx.emit('loader/volatile-update');
  assert.equal(harness.tools.has('compact_context'), false);

  harness.state.compactTool = true;
  harness.state.statusTool = true;
  harness.state.guidance = true;
  harness.ctx.emit('loader/volatile-update');
  assert.ok(harness.tools.has('compact_context'));
  assert.ok(harness.tools.has('context_status'));
  assert.equal(harness.sections.length, 1);
});

test('uses a configured PTC default when run_code omits timeoutMs', () => {
  const harness = makeHarness({ ptcTimeoutMs: 300000 });
  const spec = harness.ptcRuntime.resolve({ program: '', bindings: [] });
  assert.equal(spec.timeoutMs, 300000);
});

test('uses a per-model PTC default without a global default', () => {
  const harness = makeHarness({ ptcModelTimeouts: { 'slow/m': 300000 } });
  harness.session.requestHeader = () => ({ config: { provider: 'slow', model: 'm', maxTokens: 1000 } });
  const spec = harness.ptcRuntime.resolve({
    program: '',
    bindings: [],
    stateOwner: { session: harness.session, options: {} },
  });
  assert.equal(spec.timeoutMs, 300000);
});

test('uses and caps a per-model PTC default', () => {
  const harness = makeHarness({
    ptcTimeoutMs: 300000,
    ptcModelTimeouts: { 'slow/m': 900000 },
  });
  harness.session.requestHeader = () => ({ config: { provider: 'slow', model: 'm', maxTokens: 1000 } });
  const spec = harness.ptcRuntime.resolve({
    program: '',
    bindings: [],
    stateOwner: { session: harness.session, options: {} },
  });
  assert.equal(spec.timeoutMs, 600000);
});

test('respects an explicit run_code timeout', () => {
  const harness = makeHarness({ ptcTimeoutMs: 300000 });
  const spec = harness.ptcRuntime.resolve({ program: '', bindings: [], timeoutMs: 1000 });
  assert.equal(spec.timeoutMs, 1000);
});

test('does not wrap the PTC runtime without PTC defaults', () => {
  const harness = makeHarness();
  assert.equal(harness.ptcRuntime.resolve, harness.originalResolve);
});

test('does not read the route for a global-only PTC default', () => {
  const harness = makeHarness({ ptcTimeoutMs: 300000 });
  let headerReads = 0;
  harness.session.requestHeader = () => {
    headerReads += 1;
    return { config: { provider: 'slow', model: 'm', maxTokens: 1000 } };
  };
  harness.ptcRuntime.resolve({ program: '', bindings: [] });
  assert.equal(headerReads, 0);
});

test('uses custom guidance text when provided', () => {
  const harness = makeHarness({ guidance: true, guidanceText: 'CUSTOM POLICY: compact before large reads.' });
  assert.equal(harness.sections[0].text({}), 'CUSTOM POLICY: compact before large reads.');
});

test('the optional pressure line is registered only when enabled', () => {
  const harness = makeHarness({ pressureContext: true });
  assert.equal(harness.contexts.length, 1);
});

test('delegates compaction to the native pressure policy', async () => {
  const harness = makeHarness({ projected: 800, window: 1000 });
  const signal = new AbortController().signal;
  const agent = { session: harness.session, options: {} };
  const result = await harness.tool().execute({}, { agent, signal });
  assert.deepEqual(result, {
    ok: true,
    compactedItems: 2,
    freedTokens: 500,
    contextPercent: 30,
    mode: 'pressure',
  });
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].agent, agent);
  assert.equal(harness.calls[0].trigger, 'pressure');
  assert.equal(harness.calls[0].signal, signal);
});

test('reports an explicit failure when the native retention policy is unavailable', async () => {
  const harness = makeHarness({ projected: 200, window: 1000 });
  harness.ctx.compaction.compactIfNeeded = async () => null;
  harness.ctx.compaction.config = undefined;
  const result = await harness.tool().execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /native pressure policy did not compact/);
  assert.match(result.reason, /retained-tail policy is unavailable/);
  assert.equal(harness.count, 0);
});

test('falls back to the native retained-tail policy below the threshold', async () => {
  const harness = makeHarness({
    projected: 200,
    window: 1000,
    policy: { thresholdRatio: 0.8, retainTail: true, headroomTokens: 100, retainRatio: 0.5, auto: true, modelPolicies: [] },
  });
  harness.ctx.compaction.compactIfNeeded = async () => null;
  harness.session.requestHeader = () => ({ config: { provider: 'test', model: 'test', maxTokens: 100 } });
  const result = await harness.tool().execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'retention');
  assert.equal(result.compactedItems, 2);
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].retention, true);
  assert.equal(harness.calls[0].start, harness.session.surface.nodes[1]);
  assert.equal(harness.calls[0].end, harness.session.surface.nodes[2]);
});

test('the retained-tail fallback measures the surface exactly once', async () => {
  const harness = makeHarness({
    policy: { thresholdRatio: 0.8, retainTail: true, headroomTokens: 100, retainTokens: 500, auto: true, modelPolicies: [] },
  });
  harness.ctx.compaction.compactIfNeeded = async () => null;
  harness.session.requestHeader = () => ({ config: { provider: 'test', model: 'test', maxTokens: 100 } });
  // Force a projection miss: a stray readPressure would have to measure.
  harness.ctx.get = () => undefined;
  const counted = countMeasures(harness);
  const result = await harness.tool().execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'retention');
  assert.equal(counted.count, 1);
});

test('a native pressure compaction never measures just for the percentage', async () => {
  const harness = makeHarness();
  harness.ctx.get = () => undefined;
  const counted = countMeasures(harness);
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true);
  // A measure-only reading has no window, so pressurePercent cannot render.
  assert.equal(result.contextPercent, undefined);
  assert.equal(counted.count, 0);
});

test('the empty-retention outcome measures once and skips the percentage read', async () => {
  const harness = makeHarness({
    policy: { thresholdRatio: 0.8, retainTail: true, headroomTokens: 100, retainTokens: 100000, auto: true, modelPolicies: [] },
  });
  harness.ctx.compaction.compactIfNeeded = async () => null;
  harness.session.requestHeader = () => ({ config: { provider: 'test', model: 'test', maxTokens: 100 } });
  harness.ctx.get = () => undefined;
  const counted = countMeasures(harness);
  const result = await harness.tool().execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /neither the native pressure policy/);
  assert.equal(counted.count, 1);
});

test('the status tool still measures when the projection is unavailable', async () => {
  const harness = makeHarness();
  harness.ctx.get = () => undefined;
  const counted = countMeasures(harness);
  const result = await harness.tool('context_status').execute(
    { include_policy: false },
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.source, 'surface');
  assert.equal(result.tokens, 800);
  assert.equal(counted.count, 1);
});

test('prompt pressure reads only the selected hot unit and never the persisted header cache', () => {
  const harness = makeHarness({ pressureContext: true });
  const measured = countMeasures(harness);
  let reads = 0;
  harness.ctx.get = service => service !== 'sessionProjections' ? undefined : {
    getProjections(session, keys) {
      reads++; assert.equal(session, harness.session);
      assert.deepEqual(keys, ['contextPressure']);
      return { asOfSeq: session.seq - 1, meta: { contextPressure: { registered: true, error: false, seq: session.seq - 1 } },
        values: { contextPressure: { projectedTokens: 800, contextWindow: 1000 } } };
    },
    getProjectionsFromCache() { assert.fail('a header-only cache cannot prove live pressure'); },
  };
  assert.match(harness.contexts[0].text({ agent: { session: harness.session } }), /~80% of the window/);
  assert.equal(reads, 1); assert.equal(measured.count, 0);
});

for (const fault of ['missing', 'stopped', 'released', 'trailing-key', 'trailing-cut']) test('pressure and breakdown reject ' + fault + ' projection data', async () => {
  const harness = makeHarness({ pressureContext: true });
  const measured = countMeasures(harness);
  const reads = [];
  harness.ctx.get = service => service !== 'sessionProjections' ? undefined : {
    getProjections(session, [key]) {
      reads.push(key);
      const seq = session.seq - 1;
      return { asOfSeq: fault === 'trailing-cut' ? seq - 1 : seq,
        meta: fault === 'missing' ? {} : { [key]: { registered: fault !== 'released', error: fault === 'stopped', seq: fault === 'trailing-key' ? seq - 1 : seq } },
        values: { contextPressure: { projectedTokens: 980, contextWindow: 1000 },
          contextBreakdown: { systemTokens: 20, toolsTokens: 40, messageTokens: 920 } } };
    },
  };
  const agent = { session: harness.session, options: {} };
  assert.equal(harness.contexts[0].text({ agent }), '');
  assert.equal(measured.count, 0);
  const status = await harness.tool('context_status').execute({ include_policy: false, include_breakdown: true },
    { agent, signal: new AbortController().signal });
  assert.equal(status.source, 'surface'); assert.equal(status.tokens, 800);
  assert.equal(status.window, undefined); assert.equal(status.systemTokens, undefined);
  assert.equal(measured.count, 1);
  assert.deepEqual(reads, ['contextPressure', 'contextPressure', 'contextBreakdown']);
});

test('rejects arguments because the native policy owns selection', async () => {
  const harness = makeHarness();
  const exec = { agent: { session: harness.session, options: {} }, signal: new AbortController().signal };
  const keepTurns = await harness.tool().execute({ keep_turns: 0 }, exec);
  assert.equal(keepTurns.ok, false);
  assert.match(keepTurns.reason, /takes no arguments/);
  const unknown = await harness.tool().execute({ keepTurns: 1 }, exec);
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /takes no arguments/);
  const notObject = await harness.tool().execute('nope', exec);
  assert.equal(notObject.ok, false);
  assert.equal(harness.count, 0);
});

test('requires an agent turn', async () => {
  const harness = makeHarness();
  const result = await harness.tool().execute({}, { signal: new AbortController().signal });
  assert.equal(result.ok, false);
  assert.match(result.reason, /agent turn/);
});

test('retries a transient model failure with backoff', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('upstream 503 overloaded');
    return { shadowedSeqs: [1], shadowedTokenCount: 10 };
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

test('retries a request-timeout status', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('upstream timed out');
      error.status = 408;
      throw error;
    }
    return { shadowedSeqs: [1], shadowedTokenCount: 10 };
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

test('retries once when the native error is classified as changed', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('manual compaction changed');
      error.code = 'changed';
      throw error;
    }
    return { shadowedSeqs: [1], shadowedTokenCount: 10 };
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

test('does not retry a deterministic oversized-summary failure', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    throw new Error('summary is not smaller than the shadowed content');
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, false);
  assert.equal(attempts, 1);
});

test('does not retry a deterministic max-tokens summary', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    const error = new Error('summarization truncated at the token cap (incomplete checkpoint)');
    error.code = 'MAX_TOKENS';
    throw error;
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, false);
  assert.equal(attempts, 1);
});

test('does not retry unsupported native reasoning effort even when the message looks transient', async () => {
  const harness = makeHarness({ retryAttempts: 5, retryDelayMs: 0 });
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts++;
    throw Object.assign(new Error('upstream 503 overloaded'), { code: 'UNSUPPORTED_REASONING_EFFORT' });
  };
  const result = await harness.tool().execute({}, { agent: { session: harness.session, options: {} }, signal: new AbortController().signal });
  assert.equal(result.ok, false); assert.equal(attempts, 1);
});

test('does not retry a native content refusal even when the message carries a transient marker', async () => {
  const harness = makeHarness({ retryAttempts: 5, retryDelayMs: 0 });
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    const error = new Error('upstream 503 overloaded: DeepSeek refused to answer under its content safety review');
    error.code = 'CONTENT_REFUSED';
    throw error;
  };
  const result = await harness.tool().execute({}, { agent: { session: harness.session, options: {} }, signal: new AbortController().signal });
  assert.equal(result.ok, false);
  assert.equal(attempts, 1);
  assert.match(result.reason, /content safety review/);
});

test('stops after the configured transient retry budget', async () => {
  const harness = makeHarness({ retryAttempts: 1 });
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    throw new Error('upstream 503 overloaded');
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /compaction failed/);
  assert.equal(attempts, 2);
});

test('maps a busy compaction to a readable reason', async () => {
  const harness = makeHarness();
  harness.ctx.compaction.compactIfNeeded = async () => {
    const error = new Error('busy');
    error.code = 'busy';
    throw error;
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /already running/);
});

test('retries once after a surface change', async () => {
  const harness = makeHarness();
  let attempts = 0;
  harness.ctx.compaction.compactIfNeeded = async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('compaction: session surface changed during summarization');
      error.name = 'SurfaceChangedError';
      throw error;
    }
    return { shadowedSeqs: [1, 2], shadowedTokenCount: 10 };
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

test('reports a persistent surface change after the retry', async () => {
  const harness = makeHarness();
  harness.ctx.compaction.compactIfNeeded = async () => {
    const error = new Error('compaction: session surface changed during summarization');
    error.name = 'SurfaceChangedError';
    throw error;
  };
  const result = await harness.tool().execute(
    {},
    { agent: { session: harness.session, options: {} }, signal: new AbortController().signal },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /conversation changed/);
});

test('injects a quantized pressure line only above the floor', () => {
  const harness = makeHarness({ projected: 800, window: 1000, pressureContext: true });
  const text = harness.contexts[0].text({ agent: { session: harness.session } });
  assert.match(text, /~80% of the window/);

  const low = makeHarness({ projected: 200, window: 1000, pressureContext: true });
  assert.equal(low.contexts[0].text({ agent: { session: low.session } }), '');
  assert.equal(harness.contexts[0].text({}), '');
});

test('the optional pressure line does not measure the whole surface when projection is empty', () => {
  const harness = makeHarness({ pressureContext: true });
  let measured = 0;
  harness.ctx.get = (service) => (service === 'sessionProjections'
    ? { getProjections() { return { meta: {}, values: {} }; } }
    : undefined);
  harness.ctx.tokenMeter.measure = () => {
    measured += 1;
    return { surfaceTokens: 1 };
  };
  const text = harness.contexts[0].text({ agent: { session: harness.session } });
  assert.equal(text, '');
  assert.equal(measured, 0);
});

test('hides its prompt contributions when the tool is restricted away', () => {
  const harness = makeHarness({ pressureContext: true });
  harness.hide();
  assert.equal(harness.sections[0].text({ agent: {} }), '');
  assert.equal(harness.contexts[0].text({ agent: { session: harness.session } }), '');
});

test('checks executable visibility on every assembly and fails closed on lookup errors', () => {
  const harness = makeHarness();
  const agent = {};
  assert.match(harness.sections[0].text({ agent }), /Context management/);
  harness.ctx.tools.get = () => undefined;
  assert.equal(harness.sections[0].text({ agent }), '');
  harness.ctx.tools.get = () => { throw new Error('unknown admission'); };
  assert.equal(harness.sections[0].text({ agent }), '');
});

test('the status tool reads occupancy and the backend policy', async () => {
  const harness = makeHarness({ projected: 80000, window: 200000 });
  const result = await harness.tool('context_status').execute(
    { include_breakdown: true },
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.tokens, 80000);
  assert.equal(result.window, 200000);
  assert.equal(result.percent, 40);
  assert.equal(result.remaining, 120000);
  assert.equal(result.source, 'provider');
  assert.equal(result.policyKnown, true);
  assert.equal(result.auto, true);
  assert.equal(result.threshold, 134464);
  assert.equal(result.thresholdPercent, 67);
  assert.equal(result.retain, 30400);
  assert.equal(result.aboveThreshold, false);
  assert.equal(result.systemTokens, 2000);
  assert.equal(result.toolsTokens, 6000);
  assert.equal(result.messageTokens, 72000);

  const text = harness.tool('context_status').output.render({}, result)[0].text;
  assert.match(text, /Context: ~40%/);
  assert.match(text, /threshold ~134,464/);
  assert.match(text, /Breakdown/);
});

test('only proportional verbatim retention reserves the durable request output cap', async () => {
  const harness = makeHarness({ projected: 134464, window: 200000 });
  const exec = { agent: { session: harness.session, options: {} }, signal: new AbortController().signal };
  const read = () => harness.tool('context_status').execute({}, exec);
  harness.session.requestHeader = () => ({ config: { provider: 'test', model: 'test', maxTokens: 200000 } });
  const policy = harness.ctx.compaction.config;
  const proportional = await read();
  assert.equal(proportional.threshold, 134464);
  assert.equal(proportional.retain, undefined);
  assert.match(proportional.policyReason, /message budget.*retainRatio/);
  policy.modelPolicies = [{ provider: 'test', model: 'test', retainTokens: 500 }];
  const fixed = await read();
  assert.equal(fixed.policyReason, undefined);
  assert.equal(fixed.threshold, 134464);
  assert.equal(fixed.aboveThreshold, true);
  assert.equal(fixed.retain, 500);
  policy.modelPolicies = [{ provider: 'test', model: 'test', retainTail: false }];
  const quoted = await read();
  assert.equal(quoted.policyReason, undefined);
  assert.equal(quoted.retain, 0);
  assert.equal(quoted.threshold, fixed.threshold);
});

test('an unavailable adapter reservation does not become a zero cap for proportional retention', async () => {
  const harness = makeHarness({ window: 200000 });
  const exec = { agent: { session: harness.session, options: { provider: 'test', model: 'test' } }, signal: new AbortController().signal };
  const read = () => harness.tool('context_status').execute({}, exec);
  let lookups = 0;
  harness.ctx.llm.resolveModelInfo = async () => { lookups++; throw new Error('adapter unavailable'); };
  const invalid = await read();
  assert.equal(invalid.threshold, 134464);
  assert.equal(invalid.retain, undefined);
  assert.match(invalid.policyReason, /reservation.*unknown/);
  harness.ctx.compaction.config.retainTail = false;
  assert.equal((await read()).retain, 0);
  assert.equal(lookups, 1, 'quoted dialogue needs no output reservation');
});

test('a missing resolved summary budget does not authorize a retention fallback', async () => {
  const harness = makeHarness({ window: 200000 });
  const exec = { agent: { session: harness.session, options: { provider: 'test', model: 'test' } }, signal: new AbortController().signal };
  harness.ctx.compaction.compactIfNeeded = async () => null;
  delete harness.ctx.compaction.config.minSummaryTokens;
  const status = await harness.tool('context_status').execute({}, exec);
  assert.equal(status.policyKnown, false);
  assert.equal(status.threshold, undefined);
  assert.match((await harness.tool().execute({}, exec)).reason, /retained-tail policy is unavailable/);
  assert.equal(harness.count, 0);
});

test('insufficient summary room blocks early compaction even if native pressure declined', async () => {
  const harness = makeHarness({ projected: 200, window: 1000, policy: {
    thresholdRatio: 1, headroomTokens: 133, retainTail: false, retainRatio: 0.16, auto: true,
  } });
  const exec = { agent: { session: harness.session, options: { provider: 'test', model: 'test' } }, signal: new AbortController().signal };
  harness.ctx.compaction.compactIfNeeded = async () => null;
  assert.match((await harness.tool().execute({}, exec)).reason, /minSummaryTokens/);
  assert.equal(harness.count, 0);
  harness.ctx.compaction.config.headroomTokens = 134;
  assert.equal((await harness.tool().execute({}, exec)).mode, 'retention');
  assert.equal(harness.count, 1);
});

test('the status tool degrades when the backend exposes no config', async () => {
  const harness = makeHarness();
  harness.ctx.compaction.config = undefined;
  const result = await harness.tool('context_status').execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.policyKnown, false);
  assert.match(result.policyReason, /does not expose/);
});

test('the status tool reports an invalid retention policy without inventing numbers', async () => {
  const harness = makeHarness({
    projected: 50000,
    window: 200000,
    policy: { thresholdRatio: 0.8, retainTail: true, headroomTokens: 1000, retainTokens: 999999, auto: true, modelPolicies: [] },
  });
  const result = await harness.tool('context_status').execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.policyKnown, true);
  assert.equal(result.threshold, 160000);
  assert.equal(result.retain, 999999);
  assert.match(result.policyReason, /retained tail/);
});

test('the status tool honors model-policy retention precedence', async () => {
  const harness = makeHarness({
    projected: 50000,
    window: 200000,
    policy: {
      thresholdRatio: 0.8, retainTail: true,
      headroomTokens: 1000,
      retainTokens: 45000,
      auto: true,
      modelPolicies: [{ provider: 'test', model: 'test', retainRatio: 0.1 }],
    },
  });
  const result = await harness.tool('context_status').execute(
    {},
    {
      agent: { session: harness.session, options: { provider: 'test', model: 'test' } },
      signal: new AbortController().signal,
    },
  );
  assert.equal(result.policyKnown, true);
  assert.equal(result.retain, 19000);
});

test('both tools can be switched off independently', () => {
  const noStatus = makeHarness({ statusTool: false });
  assert.equal(noStatus.tool('context_status'), undefined);
  assert.notEqual(noStatus.tool('compact_context'), undefined);

  const noCompact = makeHarness({ compactTool: false, pressureContext: true });
  assert.equal(noCompact.tool('compact_context'), undefined);
  assert.notEqual(noCompact.tool('context_status'), undefined);
  assert.equal(noCompact.sections.length, 0);
  assert.equal(noCompact.contexts.length, 0);

  const noGuidance = makeHarness({ guidance: false });
  assert.equal(noGuidance.sections.length, 0);
});

test('renders success and failure results', () => {
  const harness = makeHarness();
  const success = harness.tool().output.render({}, {
    ok: true,
    compactedItems: 2,
    freedTokens: 1234,
    contextPercent: 40,
  });
  assert.match(success[0].text, /Compacted 2 older history items/);
  assert.match(success[0].text, /continue the task/);
  const failure = harness.tool().output.render({}, { ok: false, reason: 'nothing to do' });
  assert.equal(failure[0].text, 'nothing to do');
});

test('unload disposes both tools and prompt contributions and restores its PTC override', () => {
  const h = makeHarness({ pressureContext: true, ptcTimeoutMs: 400000 });
  assert.equal(h.tools.size, 2); assert.equal(h.sections.length, 1); assert.equal(h.contexts.length, 1);
  assert.notEqual(h.ptcRuntime.resolve, h.originalResolve);
  h.dispose();
  assert.equal(h.tools.size, 0); assert.equal(h.sections.length, 0); assert.equal(h.contexts.length, 0);
  assert.equal(h.ptcRuntime.resolve, h.originalResolve);
  h.dispose();
});

test('an invalid live write keeps the last valid context layout and PTC defaults', () => {
  const h = makeHarness({ mutable: true, ptcTimeoutMs: 300000 });
  const tool = h.tool(); const resolve = h.ptcRuntime.resolve;
  h.state.retryAttempts = -1;
  h.ctx.emit('loader/volatile-update');
  assert.equal(h.tool(), tool); assert.equal(h.ptcRuntime.resolve, resolve);
  h.dispose();
});

test('unload does not clobber a later PTC resolve owner', () => {
  const h = makeHarness({ ptcTimeoutMs: 300000 });
  const later = () => ({ timeoutMs: 1234 });
  h.ptcRuntime.resolve = later;
  h.dispose();
  assert.equal(h.ptcRuntime.resolve, later);
});
