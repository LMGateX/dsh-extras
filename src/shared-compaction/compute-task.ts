import type { SharedCompactionSnapshot } from './store.ts';

/** Validated public rules only. Diagnostics and admission stay on the route. */
export function compute(snapshot: SharedCompactionSnapshot): string {
    return JSON.stringify(snapshot);
}
