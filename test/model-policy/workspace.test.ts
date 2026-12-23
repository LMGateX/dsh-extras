import test from 'node:test';
import assert from 'node:assert/strict';
import { symbols } from '@deepseek-ai/cordis';
import { createSessionIdentityBatch, resolveSessionIdentity } from '../../src/modules/model-policy/workspace.ts';

test('one live refresh: 20 children × 100 workspaces share a scan, not the next lookup', async () => {
    let reads = 0;
    const members = Array.from({ length: 100 }, (_, i) => i ? [] as string[] : ['root', 'root']);
    const rows = members.map((ids, i) => ({
        id: `w${i}`, get sessionIds() { reads++; return ids; },
    }));
    const services: Record<string, unknown> = {
        workspaceRegistry: { list: () => rows, findByMainDirectory: () => assert.fail('ambiguous membership cannot fall back') },
        sessions: { get: (id: string) => ({ header: id === 'root' ? { id, cwd: '/root' } : { id, origin: 'subagent', parentSession: 'root' } }) },
    };
    const ctx = { get: (name: string) => services[name] };
    const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const baseline = await Promise.all(ids.map(id => resolveSessionIdentity(ctx, id)));
    assert.equal(reads, 2000);
    reads = 0;
    const resolve = createSessionIdentityBatch(ctx);
    const actual = await Promise.all(ids.map(id => resolve(id)));
    assert.deepEqual(actual, baseline);
    assert.deepEqual(actual[0], { workspaceId: 'w0', rootSessionId: 'root', descendant: true });
    assert.equal(reads, 100);
    members[99].push('root');
    assert.equal(await resolve('root'), undefined);
    members[0].length = 0;
    assert.deepEqual(await resolve('root'), { workspaceId: 'w99', rootSessionId: 'root', descendant: false });
    assert.equal(reads, 300);
});

test('a cold parent resumes against fresh membership and closes its observation', async () => {
    const gate = Promise.withResolvers<void>();
    let disposed = 0;
    const rows = [{ id: 'a', sessionIds: ['r'] }, { id: 'b', sessionIds: ['s'] }];
    const services: Record<string, unknown> = {
        workspaceRegistry: { list: () => rows },
        sessions: { get: (id: string) => id === 'child' ? undefined : { header: { id } } },
        sessionQuery: { async observeSession(id: string) {
            await gate.promise;
            return { header: { id, origin: 'subagent', parentSession: 'r' }, [Symbol.dispose]() { disposed++; } };
        } },
    };
    const resolve = createSessionIdentityBatch({ get: (name: string) => services[name] });
    const pending = resolve('child');
    const live = await Promise.all([resolve('r'), resolve('s')]);
    assert.deepEqual(live.map(value => value?.workspaceId), ['a', 'b']);
    rows[0].sessionIds.length = 0;
    rows[1].sessionIds.push('r');
    gate.resolve();
    assert.deepEqual(await pending, { workspaceId: 'b', rootSessionId: 'r', descendant: true });
    assert.equal(disposed, 1);
});

for (const batch of [false, true]) test(`exact path proof checks backing registry despite fresh proxies (batch=${batch})`, async () => {
    for (const replace of [false, true]) {
        const started = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const initial = {
            list: () => [],
            async findByMainDirectory() { started.resolve(); await gate.promise; return [{ id: 'old' }]; },
        };
        let registry = initial;
        const ctx = { get(name: string) {
            if (name === 'workspaceRegistry') return { ...registry, [symbols.original]: registry };
            if (name === 'sessions') return { get: (id: string) => ({ header: { id, cwd: '/root' } }) };
        } };
        const pending = batch ? createSessionIdentityBatch(ctx)('r') : resolveSessionIdentity(ctx, 'r');
        await started.promise;
        if (replace) registry = { list: () => [], async findByMainDirectory() { return [{ id: 'new' }]; } };
        gate.resolve();
        assert.deepEqual(await pending, replace ? undefined : { workspaceId: 'old', rootSessionId: 'r', descendant: false });
    }
});

test('ambiguity appearing while exact path resolution is pending fails closed', async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const rows = ['a', 'b'].map(id => ({ id, sessionIds: [] as string[] }));
    const services: Record<string, unknown> = {
        workspaceRegistry: { list: () => rows, async findByMainDirectory() { started.resolve(); await gate.promise; return [rows[0]]; } },
        sessions: { get: (id: string) => ({ header: { id, cwd: '/root' } }) },
    };
    const resolve = createSessionIdentityBatch({ get: (name: string) => services[name] });
    const pending = resolve('r');
    await started.promise;
    for (const row of rows) row.sessionIds.push('r');
    gate.resolve();
    assert.equal(await pending, undefined);
});
