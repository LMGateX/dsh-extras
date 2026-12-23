import { symbols } from '@deepseek-ai/cordis';

/** Native immutable provenance, not mutable working-directory state or path prefixes.
 * The native host stamps origin/parentSession before awaited agent/created, while managed
 * Subagent.rootOf() membership publishes later. Creation defaults and cold-session
 * compaction therefore use these public durable creator facts, not live ownership.
 */
export interface SessionIdentity {
    workspaceId: string;
    rootSessionId: string;
    descendant: boolean;
}
// null denotes ambiguous membership; only undefined permits an exact path lookup.
type Membership = string | null | undefined;
type Lookup = (root: string) => Promise<Membership>;

/** Only queue root IDs, never a registry snapshot. Each flush builds and discards
 * a fresh index synchronously, including after cold header or metadata awaits. */
export function createSessionIdentityBatch(ctx: any) {
    let pending = new Map<string, PromiseWithResolvers<Membership>>();
    function flush() {
        const requests = pending;
        pending = new Map();
        try {
            const rows = ctx.get('workspaceRegistry').list();
            const matches = new Map<string, number | null>();
            for (const [index, row] of rows.entries()) {
                for (const id of row.sessionIds) {
                    if (!requests.has(id)) continue;
                    const prior = matches.get(id);
                    matches.set(id, prior === undefined || prior === index ? index : null);
                }
            }
            for (const [id, request] of requests) {
                const index = matches.get(id);
                request.resolve(index == null ? index : rows[index].id);
            }
        } catch (error) {
            for (const request of requests.values()) request.reject(error);
        }
    }
    const lookup: Lookup = id => {
        const existing = pending.get(id);
        if (existing) return existing.promise;
        const request = Promise.withResolvers<Membership>();
        if (!pending.size) queueMicrotask(flush);
        pending.set(id, request);
        return request.promise;
    };
    return (sessionId: string, signal?: AbortSignal) => resolveIdentity(ctx, sessionId, signal, lookup);
}

export function resolveSessionIdentity(ctx: any, sessionId: string, signal?: AbortSignal): Promise<SessionIdentity | undefined> {
    return resolveIdentity(ctx, sessionId, signal);
}

async function resolveIdentity(ctx: any, sessionId: string, signal?: AbortSignal, lookup?: Lookup): Promise<SessionIdentity | undefined> {
    const seen = new Set<string>();
    let id = sessionId;
    let descendant = false;
    while (!seen.has(id)) {
        if (signal?.aborted)
            return;
        seen.add(id);
        let header = ctx.get('sessions')?.get(id)?.header;
        if (!header) {
            const query = ctx.get('sessionQuery');
            if (!query?.observeSession)
                return;
            const observation = await query.observeSession(id, { signal, projectionMode: 'none' });
            try {
                header = observation.header;
            }
            finally {
                observation[Symbol.dispose]();
            }
        }
        if (!header || header.id !== id)
            return;
        if (header.origin === 'subagent') {
            if (typeof header.parentSession !== 'string' || !header.parentSession)
                return;
            descendant = true;
            id = header.parentSession;
            continue;
        }
        if (signal?.aborted) return;
        const registry = ctx.get('workspaceRegistry');
        if (!registry) return;
        const member = lookup ? await lookup(id) : membership(registry, id);
        if (member === null || signal?.aborted || (lookup && !sameRegistry(ctx, registry)))
            return;
        // Native controllers attach after agent/created. Several workspaces can now
        // share a main directory; never select the first by registry order.
        if (member !== undefined) return { workspaceId: member, rootSessionId: id, descendant };
        if (!header.cwd) return;
        const matches = await registry.findByMainDirectory(header.cwd);
        if (matches.length !== 1) return;
        const workspace = matches[0];
        if (!workspace || signal?.aborted || !sameRegistry(ctx, registry)) return;
        const attached = lookup ? await lookup(id) : membership(registry, id);
        if (signal?.aborted || (lookup && !sameRegistry(ctx, registry)) || (attached !== undefined && attached !== workspace.id)) return;
        return { workspaceId: workspace.id, rootSessionId: id, descendant };
    }
}
// Cordis may return a fresh scoped proxy per read; compare the backing services.
function sameRegistry(ctx: any, registry: any): boolean {
    const current = ctx.get('workspaceRegistry');
    return (current?.[symbols.original] ?? current) === (registry[symbols.original] ?? registry);
}
function membership(registry: any, id: string): Membership {
    const matches = registry.list().filter((w: any) => w.sessionIds.includes(id));
    return matches.length > 1 ? null : matches[0]?.id;
}
export async function resolveSessionWorkspace(ctx: any, sessionId: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
        return (await resolveSessionIdentity(ctx, sessionId, signal))?.workspaceId;
    }
    catch {
        return undefined;
    }
}
