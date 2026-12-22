import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ElasticPool } from '../../src/compute/pool.ts';

const file = new URL('./worker-fixture.mjs', import.meta.url).href;
const bytes = 1024;
const client = () => ({file, closed: false});
async function until(f: () => boolean) {
  const end = performance.now() + 4000;
  while (!f()) { assert.ok(performance.now() < end, 'condition timed out'); await delay(10); }
}

test('one elastic budget grows with pending work, shrinks under pressure and idles to zero', async t => {
  let capacity = 1;
  const pool = new ElasticPool(() => ({capacity, byteLimit: 65536}), {sampleMs: 20, idleMs: 200});
  const a = client(), b = client();
  t.after(async () => { await pool.release(a); await pool.release(b); });
  assert.equal(pool.stats().workers, 0);
  const first = await pool.submit(a, 'echo', {n:1}, {bytes});
  assert.ok(first);
  assert.deepEqual((first.value as any).env, []);
  assert.deepEqual((first.value as any).argv, []);
  assert.ok((first.value as any).threadId > 0);
  const again = await pool.submit(b, 'echo', {}, {bytes});
  assert.equal((again?.value as any).threadId, (first.value as any).threadId);
  capacity = 3;
  const batch = Array.from({length: 5}, (_, n) => pool.submit(n%2 ? a : b, 'echo', {delay: 200, n}, {bytes, owner: String(n)}));
  await until(() => pool.stats().workers === 3);
  capacity = 1;
  const results = await Promise.all(batch);
  assert.deepEqual(results.map(r => (r?.value as any).payload.n), [0,1,2,3,4]);
  await until(() => pool.stats().workers === 1);
  await until(() => pool.stats().workers === 0);
  capacity = 0;
  await delay(35);
  assert.equal(await pool.submit(a, 'echo', {}, {bytes}), undefined);
  assert.equal(pool.stats().workers, 0);
});

test('bounded admission, abort, failure, timeout and disposal settle each caller and release capacity', async () => {
  const pool = new ElasticPool(() => ({capacity: 1, byteLimit: bytes * 2}), {timeoutMs: 1000});
  const a = client(), b = client();
  const abort = new AbortController();
  const busy = pool.submit(a, 'stall', {}, {bytes, signal: abort.signal});
  const queued = pool.submit(b, 'echo', {}, {bytes});
  assert.equal(await pool.submit(b, 'echo', {}, {bytes}), undefined);
  abort.abort();
  assert.equal(await busy, undefined);
  assert.ok(await queued);
  assert.equal(await pool.submit(a, 'stall', {}, {bytes}), undefined);
  assert.equal(pool.stats().bytes, 0);
  const pending = pool.submit(a, 'stall', {}, {bytes});
  const next = pool.submit(b, 'echo', {}, {bytes});
  await pool.release(a);
  assert.equal(await pending, undefined);
  assert.equal(await pool.submit(a, 'echo', {}, {bytes}), undefined);
  assert.ok(await next);
  await pool.release(b);
  assert.deepEqual(pool.stats(), {workers: 0, bytes: 0, queued: 0});
});

test('backlog rotates owners; queued cancellation leaves transferable storage untouched', async t => {
  const pool = new ElasticPool(() => ({capacity: 1, byteLimit: 65536}));
  const owner = client();
  t.after(() => pool.release(owner));
  const order: string[] = [];
  const send = async (label: string) => {
    const reply = await pool.submit(owner, 'echo', {label}, {bytes, owner: label[0]});
    assert.ok(reply);
    order.push(label);
  };
  const start = send('a0');
  const abort = new AbortController();
  const buffer = new ArrayBuffer(128);
  const cancelled = pool.submit(owner, 'echo', buffer, {bytes, signal: abort.signal, transfer: [buffer]});
  abort.abort();
  const rest = [send('a1'), send('a2'), send('b1')];
  assert.equal(await cancelled, undefined);
  assert.equal(buffer.byteLength, 128);
  await Promise.all([start, ...rest]);
  assert.deepEqual(order, ['a0', 'a1', 'b1', 'a2']);
  const bytesIn = new Uint8Array(buffer);
  bytesIn[0] = 17;
  const moved = await pool.submit(owner, 'echo', bytesIn, {bytes, transfer: [buffer]});
  assert.equal(buffer.byteLength, 0);
  assert.equal((moved?.value as any).payload[0], 17);
});

test('no input allocation before the initial quota is known or when the memory budget is taken', async t => {
  const ready = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const a = client();
  const pool = new ElasticPool(Object.assign(() => ({capacity: 2, byteLimit: bytes}), {ready: ready.promise}));
  t.after(() => pool.release(a));
  let prepared = 0;
  const run = () => pool.submit(a, 'echo', null, {bytes, async prepare() {
    prepared++;
    await gate.promise;
    return {payload: {ok: true}};
  }});
  const first = run();
  assert.equal(pool.stats().workers, 0);
  assert.equal(prepared, 0);
  ready.resolve();
  await until(() => prepared === 1);
  assert.equal(pool.stats().bytes, bytes);
  assert.equal(await run(), undefined);
  assert.equal(prepared, 1);
  gate.resolve();
  assert.deepEqual(((await first)?.value as any).payload, {ok: true});
  assert.equal(pool.stats().bytes, 0);
  const zero = new ElasticPool(() => ({capacity: 0, byteLimit: bytes}));
  assert.equal(await zero.submit(a, 'echo', null, {bytes, async prepare() { assert.fail('no scratch on one CPU'); }}), undefined);
  await zero.release(a);
});

for (const kind of ['exit', 'error']) test(`Worker ${kind} opens a per-entry cooldown`, async () => {
  const pool = new ElasticPool(() => ({capacity: 1, byteLimit: bytes * 2}));
  const a = client();
  const other = {file: file + '?split', closed: false};
  assert.equal(await pool.submit(a, kind, {}, {bytes}), undefined);
  assert.equal(await pool.submit(a, 'echo', {}, {bytes}), undefined);
  assert.ok(await pool.submit(other, 'echo', {}, {bytes}));
  await pool.release(a);
  await pool.release(other);
  assert.deepEqual(pool.stats(), {workers: 0, bytes: 0, queued: 0});
});
