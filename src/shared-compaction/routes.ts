/** Owner-only config-form-compatible port. Native Connection owns authentication and origin admission. */
import { Context } from '@deepseek-ai/cordis';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runCompute } from '../compute/dispatch.ts';
import { compute } from './compute-task.ts';
import { openSharedCompactionStore, type SharedCompactionSnapshot, type SharedCompactionWrite } from './store.ts';
import { prepareLegacyCompactionSeeds, legacyCompactionSeedStatus } from './legacy-seed.ts';
const KEY = Symbol.for('dsh-extras.shared-compaction.routes.v1');
const REQUIRED = Symbol.for('dsh-extras.shared-compaction.canonical-required.v1');
interface RouteRecord {
    users: number;
    owners?: Set<Context>;
    off: () => unknown;
}
// Share only the immutable JSON, never the owner decision or live legacy status.
const encodings = new WeakMap<SharedCompactionSnapshot, Promise<string | undefined>>();
function encode(ctx: Context, snapshot: SharedCompactionSnapshot, bytes: number) {
    const pending = encodings.get(snapshot);
    if (pending) return pending;
    const work = runCompute<string>(ctx, 'policy', snapshot, { bytes }).then(result => result?.value);
    encodings.set(snapshot, work);
    void work.catch(() => encodings.delete(snapshot));
    return work;
}
/** Native roots never silently execute legacy config when canonical persistence is unavailable. */
export function canonicalCompactionRequired(ctx: Context): boolean { return !!(ctx[Context.root] as unknown as Record<symbol, unknown>)[REQUIRED]; }
export function mountSharedCompactionRoutes(ctx: Context, path: string): void {
    Object.defineProperty(ctx[Context.root], REQUIRED, { value: true, configurable: true });
    ctx.inject(['webServer', 'connection', 'connection.authentication'], routeCtx => {
        const root = routeCtx[Context.root] as Context & {
            [KEY]?: Map<string, RouteRecord>;
        };
        if (!root[KEY])
            Object.defineProperty(root, KEY, { value: new Map(), configurable: true });
        const routes = root[KEY]!;
        // Refcounted routes outlive their first requester; use host-root service tracing.
        const services = root as unknown as {
            webServer: {
                register(route: unknown): () => unknown;
            };
            connection: {
                admit(req: IncomingMessage): any;
            };
        };
        routeCtx.effect(() => {
            let record = routes.get(path);
            if (!record) {
                const handler = async (req: IncomingMessage, res: ServerResponse) => {
                    const send = (code: number, body: string) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body); };
                    const json = (code: number, value: unknown) => send(code, JSON.stringify(value));
                    const admitted = (requireRoute = true) => {
                        if (res.destroyed) return false;
                        if (requireRoute && routes.get(path) !== record) {
                            json(503, { error: 'shared-compaction-unavailable' });
                            return false;
                        }
                        const admission = services.connection.admit(req);
                        if (!('rejection' in admission) && admission.peer.principal.kind === 'owner') return true;
                        res.writeHead('rejection' in admission ? admission.rejection : 403);
                        res.end();
                        return false;
                    };
                    if (!admitted()) return;
                    if (!['GET', 'PUT'].includes(req.method ?? '')) {
                        res.writeHead(405, { Allow: 'GET, PUT' });
                        res.end();
                        return;
                    }
                    if (req.method === 'PUT' && (root.get('settings') as {
                        writable?: boolean;
                    } | undefined)?.writable === false) {
                        json(403, { error: 'settings-read-only' });
                        return;
                    }
                    let store;
                    try {
                        await prepareLegacyCompactionSeeds(root);
                        store = await openSharedCompactionStore(root);
                    }
                    catch {
                        json(503, { error: 'shared-compaction-unavailable' });
                        return;
                    }
                    if (req.method === 'GET') {
                        try {
                            // Already admitted reads may finish locally after legacy bootstrap
                            // loses its route; they must not start a new worker on that scope.
                            if (!admitted(false)) return;
                            const capture = store.captureForRequest?.();
                            let snapshot = capture?.snapshot ?? store.read();
                            const bytes = capture?.encodingBytes ?? 0;
                            let body: string | undefined;
                            // Roughly 2,000 short rules. Never dispatch an unvalidated PUT body.
                            if (routes.get(path) === record && bytes >= 2 * 1024 * 1024 && bytes <= 16 * 1024 * 1024) {
                                const owner = record?.owners?.values().next().value;
                                if (owner) body = await encode(owner, snapshot, bytes);
                                if (!admitted()) return;
                                const current = store.captureForRequest!().snapshot;
                                if (current !== snapshot) {
                                    snapshot = current;
                                    body = undefined;
                                } else if (body === undefined) {
                                    body = compute(snapshot);
                                    encodings.set(snapshot, Promise.resolve(body));
                                }
                            }
                            const legacyImport = legacyCompactionSeedStatus(root, snapshot);
                            body ??= compute(snapshot);
                            send(200, legacyImport ? `${body.slice(0, -1)},"legacyImport":${JSON.stringify(legacyImport)}}` : body);
                        }
                        catch {
                            json(503, { error: 'shared-compaction-unavailable' });
                        }
                        return;
                    }
                    let candidate: SharedCompactionWrite;
                    try {
                        let body = '';
                        let bytes = 0;
                        for await (const chunk of req) {
                            bytes += Buffer.byteLength(chunk);
                            if (bytes > 262144)
                                throw new TypeError('body limit');
                            body += chunk;
                        }
                        candidate = JSON.parse(body);
                    }
                    catch {
                        json(400, { error: 'invalid-shared-compaction-policy' });
                        return;
                    }
                    if (!admitted()) return;
                    if ((root.get('settings') as {writable?: boolean} | undefined)?.writable === false) { json(403, {error: 'settings-read-only'}); return; }
                    try {
                        json(200, await store.write(candidate));
                    }
                    catch (error) {
                        const code = (error as {
                            code?: string;
                        })?.code;
                        if (code === 'revision-conflict')
                            json(409, { error: code, current: store.read() });
                        else if (error instanceof TypeError)
                            json(400, { error: 'invalid-shared-compaction-policy' });
                        else
                            json(503, { error: 'shared-compaction-unavailable' });
                    }
                };
                record = { users: 0, owners: new Set(), off: services.webServer.register({ kind: 'exact', path, handler }) };
                routes.set(path, record);
            }
            record.users++;
            record.owners?.add(routeCtx);
            const owned = record;
            return () => {
                owned.owners?.delete(routeCtx);
                if (--owned.users !== 0) return;
                owned.off();
                if (routes.get(path) === owned)
                    routes.delete(path);
            };
        });
    });
}
