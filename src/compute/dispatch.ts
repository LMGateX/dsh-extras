import { channel } from 'node:diagnostics_channel';
import type { Fiber } from '@deepseek-ai/cordis';
import { ElasticPool, type Lease, type Options } from './pool.ts';
import { createResourceSampler } from './resources.ts';

// The emitted path names the selected kernel bytes, not the mutable installation version.
declare const __EXTRAS_WORKER__: string;
const entry = typeof __EXTRAS_WORKER__ === 'string' ? __EXTRAS_WORKER__ : './local-worker.ts';
const file = new URL(entry, import.meta.url).href;
const key = Symbol.for('dsh-extras.compute.v1');
const shared = globalThis as typeof globalThis & { [key]?: ElasticPool };
const leases = new WeakMap<object, Lease>();
const observations = channel('dsh-extras.compute');

export class ComputeDisposed extends Error {
  constructor() { super('Extras compute owner disposed'); }
}

/** Return undefined when the caller should use its original local implementation.
 * Retirement rejects instead: never run a local fallback for a retired effect.
 * A worker reply is data, never authority. Recheck live state before any effect. */
export async function runCompute<T>(ctx: object, kind: string, payload: unknown, options: Options): Promise<{value:T} | undefined> {
  if (!entry || !ctx || options.signal?.aborted) return;
  const scope = ctx as {fiber?: Fiber; effect?: (start: () => () => Promise<void>, label: string) => unknown};
  if (typeof scope.effect !== 'function') return;
  const fiber = scope.fiber;
  if (fiber && (fiber.isDisposed || !fiber.isLive)) throw new ComputeDisposed();
  const owner = scope.fiber ?? ctx;
  let lease = leases.get(owner);
  const pool = shared[key] ?? new ElasticPool(createResourceSampler());
  if (!lease) {
    const current = {file, closed: false};
    try {
      scope.effect(() => async () => {
        leases.delete(owner);
        await pool.release(current);
        if (pool.unused && shared[key] === pool) delete shared[key];
      }, 'extras: release computation lease');
    } catch { throw new ComputeDisposed(); }
    shared[key] = pool;
    leases.set(owner, lease = current);
  }
  const result = await pool.submit(lease, kind, payload, options);
  // A restart can make the same fiber ready again, but never reopens its old lease.
  if (lease.closed || (fiber && (fiber.isDisposed || !fiber.isReady))) throw new ComputeDisposed();
  if (options.signal?.aborted) return;
  // Local opt-in counters only. Never publish payloads, session IDs or policy details.
  if (observations.hasSubscribers) observations.publish({kind, offloaded: !!result, ...pool.stats()});
  return result as {value:T} | undefined;
}
