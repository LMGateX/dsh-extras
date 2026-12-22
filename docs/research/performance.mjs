// Offline characterization for docs/RESEARCH_PERFORMANCE.md. No timing assertions.
// Use a disposable environment as documented; no HTTP listener or external provider.
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkNativeHost } from '../../scripts/native-host.mjs';

for (const key of ['HOME', 'DSH_HOME', 'DSH_PROFILE_DIR', 'TMPDIR']) {
  assert.ok(process.env[key], `Use the isolated environment in RESEARCH_PERFORMANCE.md: missing ${key}`);
}
const graph = await checkNativeHost(fileURLToPath(new URL('../../', import.meta.url)));
console.log(process.version, process.platform, process.arch, cpus()[0]?.model, graph.nativeVersion, graph.cordisVersion);
const warmup = 20;
const runs = 101;

// 101 sorted samples: nearest-rank median and p95, in microseconds per operation.
async function measure(label, run, batch = 1) {
  for (let i = 0; i < warmup; i++) await run();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await run();
    samples.push((performance.now() - start) * 1000 / batch);
  }
  samples.sort((a, b) => a - b);
  console.log(`${label}: median=${samples[50].toFixed(2)} p95=${samples[95].toFixed(2)} us/op`);
}

test('status: combined source, real Loader and Connection, in-process owner GET', async t => {
  const { loaderFixture } = await import('../../test/integration/loader-harness.ts');
  const combined = await import('../../src/index.ts');
  const { createStatusStore } = await import('../../client/status.ts');
  const moduleIds = Object.keys(combined.Config({}).modules);
  for (const count of [0, 100]) {
    const workspaceOverrides = Array.from({ length: count }, (_, i) => ({
      workspaceId: `w${i}`, root: { provider: 'offline', model: 'model' },
    }));
    const config = { modules: { 'model-policy': { enabled: false, workspaceOverrides } } };
    const f = await loaderFixture(t, { name: combined.name, moduleIds }, config, undefined, [], combined);
    const ready = await f.ready();
    assert.equal(ready.modules['model-policy'].phase, 'disabled');
    assert.equal(f.request().code, 200);
    await measure(`status overrides=${count}`, () => f.request());
    // Count separately so instrumentation and client parsing are not timed.
    const entries = t.mock.method(f.loader, 'entries');
    let gets = 0, publications = 0, tick;
    const bodies = new Set();
    const store = createStatusStore(combined.name, {
      legacyAtBoot: false,
      async fetch() {
        const { code, body } = f.request();
        gets++; bodies.add(body);
        return { ok: code === 200, json: async () => JSON.parse(body) };
      },
      setTimer(fn, ms) { if (ms === 1000) tick = fn; }, // Instant replies; no deadline fires.
      clearTimer() {},
    });
    const unsubscribe = store.subscribe(() => publications++);
    const stop = store.start();
    try {
      await setImmediate();
      for (let i = 1; i < 60; i++) {
        assert.equal(typeof tick, 'function', 'expected another poll');
        const next = tick;
        tick = undefined;
        next();
        await setImmediate();
      }
      assert.equal(store.getSnapshot().error, undefined);
      console.log({ gets, distinctBodies: bodies.size, publications, loaderPasses: entries.mock.callCount() });
    } finally {
      stop(); unsubscribe(); entries.mock.restore(); await f.dispose();
    }
  }
});

test('chime: one running root, no Jobs, other roots idle, new catalog wrapper each time', async () => {
  const { createChimeAdapter } = await import('../../client/chime.ts');
  const { createWatcher } = createChimeAdapter({});
  for (const count of [100, 1000, 10000]) {
    const ids = Array.from({ length: count }, (_, i) => `s${i}`);
    const byId = Object.fromEntries(ids.map((id, i) => [id, { id, running: i === 0 }]));
    const watcher = createWatcher({ now: () => 1_000_000, ring: () => assert.fail('unexpected chime') });
    try {
      watcher.update({ ids, byId });
      await measure(`chime rows=${count}`, () => watcher.update({ ids, byId }));
    } finally { watcher.dispose(); }
  }
});

test('chime: quiet session and roster lease after ten minutes without notifications', async () => {
  const { createChimeAdapter } = await import('../../client/chime.ts');
  let now = 1_000_000, leases = 0;
  const timers = new Map();
  const watcher = createChimeAdapter({}).createWatcher({
    now: () => now, readSettings: () => ({ debounceMs: 0 }), ring() {},
    setTimer(callback, delay) { timers.set(callback, now + delay); return callback; },
    clearTimer(timer) { timers.delete(timer); },
  });
  const detach = watcher.attachRoster({
    state: { getSnapshot: () => ({ rows: {} }), subscribe: () => () => {} },
    watchRows() { leases++; return () => { leases--; }; },
  });
  const update = running => watcher.update({ ids: ['r'], byId: { r: { id: 'r', running } } });
  try {
    update(true); update(false);
    now += 600_001;
    for (const [callback, deadline] of [...timers]) {
      if (deadline <= now) { timers.delete(callback); callback(); }
    }
    const beforeNotification = leases;
    update(false);
    console.log({ beforeNotification, afterNotification: leases });
  } finally { detach(); watcher.dispose(); }
});

test('activation: one warm checkpoint and sequential parent retirement', async () => {
  const { createHarness } = await import('../../test/modules/goal-wait/harness.ts');
  const h = await createHarness({ config: { waitForJobs: false } });
  try {
    const parent = h.agent('root'); h.goal(parent);
    let reads = 0;
    for (let i = 0; i < 1000; i++) {
      const child = h.agent(`child${i}`, { parent: parent.session.id });
      const id = child.session.id;
      Object.defineProperty(child.session, 'id', { get() { reads++; return id; } });
    }
    await h.turnStopping(parent);
    reads = 0;
    await h.turnStopping(parent);
    assert.equal(h.goals.peek(parent).activation, 'disarmed');
    console.log({ children: 1000, childSessionIdReads: reads });
  } finally { await h.dispose(); }

  const { createDescendantBuckets, seedDescendantsOnce, indexDescendant, detachDescendant } =
    await import('../../src/modules/goal-wait/descendants.ts');
  const buckets = createDescendantBuckets();
  const accepts = a => a.session.header.parentSession !== undefined && a.session.header.origin === 'subagent';
  seedDescendantsOnce(buckets, () => [], accepts);
  for (let i = 0; i < 10000; i++) {
    const root = { session: { id: `r${i}`, header: {} } };
    const child = { session: { id: `c${i}`, header: { origin: 'subagent', parentSession: root.session.id } } };
    indexDescendant(buckets, child, accepts);
    assert.ok(detachDescendant(buckets, child, accepts));
    assert.ok(detachDescendant(buckets, root, accepts));
  }
  console.log({ live: buckets.live.size, emptyBuckets: [...buckets.children.values()].filter(s => !s.size).length });
});

test('shared settings: equal revisions, one rule per workspace, no network', async () => {
  const { createSharedCompactionSource } = await import('../../client/shared-compaction.ts');
  const defaults = { enabled: false, rules: [{ scope: 'all', mode: 'inherit' }] };
  for (const count of [0, 100, 1000]) {
    const workspaceOverrides = Object.fromEntries(Array.from({ length: count }, (_, i) => [`w${i}`, defaults]));
    const body = JSON.stringify({ revision: 1, defaults, workspaceOverrides });
    const source = createSharedCompactionSource(async () => ({ ok: true, json: async () => JSON.parse(body) }));
    const form = source.form();
    await source.refresh('dsh-extras');
    let publications = 0;
    const off = form.subscribe(() => { publications++; form.getSnapshot(); });
    await measure(`shared overrides=${count}`, () => source.refresh());
    off();
    assert.equal(form.getSnapshot().status, 'ready');
    console.log({ bytes: Buffer.byteLength(body), identicalRefreshes: warmup + runs, publications });
    // New bodies on every poll: include UTF-8 decoding and comparison, not network time.
    // Native Response also supports the JSON-only reader on the reference release.
    const bytes = new TextEncoder().encode(body);
    const text = createSharedCompactionSource(async () => new Response(bytes));
    await text.refresh('dsh-extras');
    await measure(`shared identical text overrides=${count}`, () => text.refresh());
    assert.equal(text.form().getSnapshot().status, 'ready');
  }
});

test('workspace provenance: simultaneous lookups for children of one live root', async () => {
  const { resolveSessionIdentity, createSessionIdentityBatch } = await import('../../src/modules/model-policy/workspace.ts');
  let membershipReads = 0;
  const rows = Array.from({ length: 100 }, (_, i) => ({
    id: `w${i}`, get sessionIds() { membershipReads++; return i === 0 ? ['root'] : []; },
  }));
  const services = {
    workspaceRegistry: { list: () => rows },
    sessions: { get: id => ({ header: id === 'root' ? { id } : { id, origin: 'subagent', parentSession: 'root' } }) },
  };
  const ctx = { get: name => services[name] };
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => resolveSessionIdentity(ctx, `c${i}`)));
  assert.ok(results.every(result => result?.workspaceId === 'w0' && result.descendant));
  console.log({ children: results.length, workspaces: rows.length, membershipReads });
  if (createSessionIdentityBatch) {
    membershipReads = 0;
    const resolve = createSessionIdentityBatch(ctx);
    assert.deepEqual(await Promise.all(results.map((_, i) => resolve(`c${i}`))), results);
    console.log({ batchMembershipReads: membershipReads });
  }
});

test('compaction: injected Cordis property reads with and without the optional adapter', async t => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { default: LlmRuntime } = await import('@deepseek-ai/dsh-llm');
  const { installCompactionReasoning } = await import('../../src/shared-compaction/runtime.ts');
  for (const extra of [0, 100, 500]) {
    const ctx = new Context(); t.after(() => ctx.fiber.dispose());
    await ctx.plugin(LlmRuntime).await();
    for (let i = 0; i < extra; i++) ctx.reflect.provide(`probe${i}`, {});
    let read;
    await ctx.plugin({ name: 'lookup', inject: ['llm'], apply(scope) { read = () => scope.llm; } }).await();
    const slots = Reflect.ownKeys(ctx.reflect.store).length;
    const batch = () => { for (let i = 0; i < 20; i++) read(); };
    await measure(`llm slots=${slots} off`, batch, 20);
    let reports = 0, phase;
    const stop = installCompactionReasoning(ctx, { enabled: true, rules: [{ scope: 'all', mode: 'inherit' }] },
      value => { reports++; phase = value.phase; });
    try {
      reports = 0;
      await measure(`llm slots=${slots} on`, batch, 20);
      assert.equal(phase, 'active');
      console.log({ reads: (warmup + runs) * 20, reports });
    } finally { stop(); }
  }
});

test('retry: native normal policy, in-memory events, synthetic TIMEOUT followed by success', async () => {
  const { createRuntime, runTurn, events } = await import('../../test/modules/retry/runtime.ts');
  for (const product of [false, true]) {
    const runtime = await createRuntime({ product });
    try {
      for (const failures of [0, 1, 5]) {
        const route = `route-${failures}`;
        const handle = await runtime.createAgent({ sessionId: route, route, adapter: {
          failures, maxRetries: 5, failure: { code: 'TIMEOUT', message: 'offline' },
        } });
        const session = handle.agent.session;
        const ranges = [];
        const read = session.readEvents;
        session.readEvents = function (...args) { ranges.push(args); return read.apply(this, args); };
        let state;
        try { state = await runTurn(handle); } finally { session.readEvents = read; }
        const retries = events(state, 'llm/retry-started').length;
        assert.equal(retries, failures);
        assert.equal(state.requests.length, failures + 1);
        console.log({ product, retries, requests: state.requests.length, reads: ranges.length,
          singleEventReads: ranges.filter(([from, to]) => to === from + 1).length });
      }
    } finally { await runtime.dispose(); }
  }
});
