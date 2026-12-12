import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FeaturePlugin } from '../../src/types.ts';
import { fixture } from '../retry-policy/fixture.ts';

const root = resolve(import.meta.dirname, '../..');
const artifacts = resolve(process.env.DSH_EXTRAS_ARTIFACT_DIR ?? join(root, 'artifacts'));
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const unpack = promisify(execFile);

for (const name of ['dsh-extras', 'dsh-extras-retry']) {
  test('packed native provider retry inventory and edit: ' + name, { timeout: 20000 }, async t => {
    const temp = await mkdtemp(join(root, '.sandbox-packed-retry-'));
    t.after(async () => {
      assert.equal(dirname(temp), root); assert.ok(basename(temp).startsWith('.sandbox-packed-retry-'));
      await rm(temp, { recursive: true, force: true });
    });
    await unpack('tar', ['-xzf', join(artifacts, `${name}-${version}.tgz`), '-C', temp]);
    const entry = await import(pathToFileURL(join(temp, 'package/lib/index.js')).href) as FeaturePlugin;
    const f = await fixture(t, { pi: true }, { name, entry });
    const manifest = join(f.profile, 'package.json');
    const manifestBefore = await readFile(manifest, 'utf8');
    const inventory = await f.request();
    assert.equal(inventory.code, 200);
    assert.equal(inventory.json.targets.length, 3);
    assert.ok(!JSON.stringify(inventory.json).includes('disposable-test-secret'));
    const chosen = inventory.json.targets.find((row: { provider: string }) => row.provider === 'openai');
    assert.ok(chosen);
    const policy = { mode: 'normal', maxRetries: 0, initialDelayMs: 50, maxDelayMs: 50, jitterRatio: 0 };
    const command = { targetId: chosen.id, expectedRevision: chosen.revision, policy };
    const edited = await f.request('PUT', command);
    assert.equal(edited.code, 200);
    assert.deepEqual(edited.json.targets.find(({ id }: { id: string }) => id === chosen.id)?.policy, policy);
    const active = f.ctx.get('llm')!.providerRetryPolicy('openai');
    assert.equal(active.mode, 'normal');
    assert.equal(active.maxRetries, 0);
    assert.equal(active.initialDelayMs, 50);
    assert.equal((await f.request('PUT', command)).code, 409, 'old revision no longer admits a write');
    assert.equal(await readFile(manifest, 'utf8'), manifestBefore);
    const patch = await readFile(join(f.profile, 'cordis.patch.yml'), 'utf8');
    assert.ok(patch.includes('disposable-test-secret'));
    assert.ok(patch.includes('opaqueFuture'));
  });
}
