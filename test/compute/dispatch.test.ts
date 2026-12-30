import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { runCompute } from '../../src/compute/dispatch.ts';

test('Cordis retirement revokes the pending computation before the local fallback can run', async () => {
  const root = new Context();
  const mount = root.use({name: 'compute-owner', apply() {}});
  await mount.await();
  const ctx = mount.ctx;
  const task = runCompute(ctx, 'compact', new Float64Array(10000), {bytes: 81000});
  const revoked = assert.rejects(task, /owner disposed/);
  await Promise.all([mount.dispose(), revoked]);
  await assert.rejects(runCompute(ctx, 'compact', new Float64Array(4), {bytes: 64}), /owner disposed/);
  await root.fiber.dispose();
});

test('a restart revokes the old computation even though the fiber identity survives', async t => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const mount = root.use({name: 'restartable-owner', apply() {}});
  await mount.await();
  const {ctx} = mount;
  const {id, signal} = ctx.fiber;
  const submit = () => runCompute(ctx, 'compact', null, {bytes: 17 * 1024 ** 2});
  const revoked = assert.rejects(submit(), /owner disposed/);
  const restarting = mount.restart();
  assert.equal(signal.aborted, true);
  assert.equal(ctx.fiber.isDisposed, false);
  await assert.rejects(submit(), /owner disposed/);
  await Promise.all([restarting, revoked]);
  assert.equal(ctx.fiber.id, id);
  assert.equal(ctx.fiber.signal.aborted, false);
  assert.equal(await submit(), undefined);
});

test('a non-Cordis context, a cancelled request or over-budget payload uses no worker', async () => {
  assert.equal(await runCompute({}, 'compact', null, {bytes: 8}), undefined);
  const root = new Context();
  try {
    assert.equal(await runCompute(root, 'compact', null, {bytes: 8, signal: AbortSignal.abort()}), undefined);
    assert.equal(await runCompute(root, 'compact', null, {bytes: 17 * 1024 ** 2}), undefined);
  } finally { await root.fiber.dispose(); }
});
