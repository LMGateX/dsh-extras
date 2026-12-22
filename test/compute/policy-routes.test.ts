import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as Domain from '@deepseek-ai/dsh-storage-domain';
import * as Json from '@deepseek-ai/dsh-storage-json';
import * as model from '../../src/modules/model-policy/index.ts';
import { loaderFixture, response } from '../integration/loader-harness.ts';
import { openSharedCompactionStore } from '../../src/shared-compaction/store.ts';
import { mountSharedCompactionRoutes } from '../../src/shared-compaction/routes.ts';

test('large shared policy reads require current owner and current route, even after a successful read', async t => {
    const f = await loaderFixture(t, { name: 'policy-fixture', moduleIds: ['model-policy'], modulePlugins: { 'model-policy': model } },
        { modules: { 'model-policy': { enabled: false } }, migration: { auto: false } });
    await f.ready();
    await f.ctx.plugin(Storage).await();
    await f.ctx.plugin(Json, { root: f.profile + '/native-data' }).await();
    await f.ctx.plugin(Domain, { backend: 'json' }).await();
    const fork = f.ctx.plugin({ name: 'policy-reader', apply(ctx: Context) { mountSharedCompactionRoutes(ctx, '/policy'); } });
    await fork.await();
    const store = await openSharedCompactionStore(f.ctx);
    const rules = Array.from({ length: 100 }, (_, i) => ({ scope: 'provider' as const, mode: 'inherit' as const, provider: `供应商"${i}` }));
    const workspaceOverrides = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`工作区${i}`, { enabled: true, rules: structuredClone(rules) }]));
    const defaults = { enabled: false, rules: [] };
    assert.ok(Buffer.byteLength(JSON.stringify({ expectedRevision: 0, defaults, workspaceOverrides })) <= 262144);
    const expected = await store.write({ expectedRevision: 0, workspaceOverrides, defaults });
    const handler = f.routes.get('/policy').handler;
    const abandoned = { ...response(), destroyed: false };
    const reading = handler({ method: 'GET', headers: { host: f.host, cookie: f.ownerCookie } }, abandoned);
    abandoned.destroyed = true;
    await reading;
    assert.equal(abandoned.body.length, 0, 'do not deliver a policy after disconnect');
    const get = (headers = { host: f.host, cookie: f.ownerCookie }) => {
        const res = response();
        return handler({ method: 'GET', headers }, res).then(() => res);
    };
    const diagnostics = channel('dsh-extras.compute');
    const calls: boolean[] = [];
    const observe = (event: unknown) => {
        const { kind, offloaded } = event as { kind: string; offloaded: boolean };
        if (kind === 'policy') calls.push(offloaded);
    };
    diagnostics.subscribe(observe);
    t.after(() => { diagnostics.unsubscribe(observe); });
    const peer = f.ctx.plugin({ name: 'policy-peer', apply(ctx: Context) { mountSharedCompactionRoutes(ctx, '/policy'); } });
    await peer.await();
    await fork.dispose();
    const snapshot = store.captureForRequest!().snapshot;
    const stringifies = t.mock.method(JSON, 'stringify');
    for (const res of await Promise.all([get(), get()])) {
        assert.equal(res.code, 200);
        assert.deepEqual(JSON.parse(res.body).workspaceOverrides, expected.workspaceOverrides);
    }
    assert.equal(calls.length, 1, 'one shared large encoding while the peer survives');
    const localCalls = stringifies.mock.calls.filter(call => call.arguments[0] === snapshot).length;
    stringifies.mock.restore();
    assert.equal(localCalls, calls[0] ? 0 : 1, 'coalesce the fallback too when offload is unavailable');
    t.diagnostic(`policy worker offloaded: ${calls[0]}`);
    const headers = { host: f.host, cookie: f.ownerCookie };
    const pending = get(headers);
    headers.cookie = '';
    const denied = await pending;
    assert.equal(denied.code, 401);
    assert.equal(denied.body, '');
    await store.write({ expectedRevision: 1, defaults, workspaceOverrides: {} });
    const latest = JSON.parse((await get()).body);
    assert.equal(latest.revision, 2);
    assert.deepEqual(latest.workspaceOverrides, {});
    assert.equal(calls.length, 1, 'small responses stay local');
    await peer.dispose();
    assert.equal((await get()).code, 503);
});
