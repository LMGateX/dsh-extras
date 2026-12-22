import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { runCompute } from '../../src/compute/dispatch.ts';

test('Cordis retirement revokes the pending computation before the local fallback can run', async () => {
  const root = new Context();
  const mount = root.plugin({name: 'compute-owner', apply() {}});
  await mount.await();
  const ctx = mount.ctx;
  const task = runCompute(ctx, 'compact', new Float64Array(10000), {bytes: 81000});
  const revoked = assert.rejects(task, /owner disposed/);
  await Promise.all([mount.dispose(), revoked]);
  await assert.rejects(runCompute(ctx, 'compact', new Float64Array(4), {bytes: 64}), /owner disposed/);
  await root.fiber.dispose();
});

test('a non-Cordis context, a cancelled request or over-budget payload uses no worker', async () => {
  assert.equal(await runCompute({}, 'compact', null, {bytes: 8}), undefined);
  const root = new Context();
  try {
    assert.equal(await runCompute(root, 'compact', null, {bytes: 8, signal: AbortSignal.abort()}), undefined);
    assert.equal(await runCompute(root, 'compact', null, {bytes: 17 * 1024 ** 2}), undefined);
  } finally { await root.fiber.dispose(); }
});
