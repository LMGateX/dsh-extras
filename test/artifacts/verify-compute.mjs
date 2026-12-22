import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Exercise actual installed worker code before linking in any DSH peers.
export async function verifyCompute(packageDir, modules, server) {
  const files = (await readdir(join(packageDir, 'lib'))).filter(f => f.startsWith('compute-'));
  const compact = modules.includes('compact-context');
  const policy = compact || modules.includes('model-policy');
  const timezone = modules.includes('host-timezone');
  assert.equal(files.length, policy || timezone ? 1 : 0);
  if (!files.length) {
    assert.ok(!server.includes('node:worker_threads'));
    return;
  }
  const path = join(packageDir, 'lib', files[0]);
  assert.equal(files[0], 'compute-' + createHash('sha256').update(await readFile(path)).digest('hex') + '.js');
  assert.ok(server.includes('./' + files[0]));
  const worker = new Worker(path, {env: {}, execArgv: []});
  try {
    let id = 0;
    const request = async (kind, payload, expected) => {
      const reply = once(worker, 'message', {signal: AbortSignal.timeout(5000)});
      worker.postMessage({id: ++id, kind, payload});
      const [answer] = await reply;
      assert.deepEqual(answer, expected === undefined ? {id} : {id, value: expected});
    };
    await request('compact', new Float64Array([0, 0, 2, -1]), compact ? 2 : undefined);
    const snapshot = {revision: 1, defaults: {enabled: false, rules: []}, workspaceOverrides: {}};
    await request('policy', snapshot, policy ? JSON.stringify(snapshot) : undefined);
    const patched = 'z\n';
    const targets = [{source: 'a', prepared: {id: 'a', patches: [{before: 'a', after: 'z'}]}}];
    await request('timezone', {body: 'a\n', targets}, timezone ? {
      patched, digest: createHash('sha256').update(patched).digest('hex'),
    } : undefined);
    await request('toString', null, undefined);
  } finally { await worker.terminate(); }
}
