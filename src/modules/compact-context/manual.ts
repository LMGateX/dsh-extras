// Adapted from dsh-tool-compact-context; original MIT license retained in NOTICE.txt.
import type { Session } from '@deepseek-ai/dsh-session';
import { setImmediate } from 'node:timers/promises';
import { runCompute } from '../../compute/dispatch.ts';
import { compute, fold } from './compute-task.ts';
import { answeredCut, unreadStep, assertMeasuredSurface, pricedTail, type NativeRange, type NativeSurfaceMeasurement } from '../../shared-compaction/retention.ts';
export type { NativeRange, NativeSurfaceMeasurement } from '../../shared-compaction/retention.ts';

/** Tool-call balance delta of one surface event. */
function eventDelta(event: unknown): number {
  if (event === null || typeof event !== 'object') return 0;
  const typed = event as { type?: string; data?: { message?: { content?: unknown } } };
  if (typed.type === 'assistant/message') {
    const content = typed.data?.message?.content;
    if (!Array.isArray(content)) return 0;
    let calls = 0;
    for (const block of content) {
      if (block !== null && typeof block === 'object' && (block as { type?: string }).type === 'tool-call') calls += 1;
    }
    return calls;
  }
  if (typed.type === 'tool/result') return -1;
  return 0;
}

// A single balanced prefix, not a cached retention decision. Appends preserve
// its balance; replacements and projected content changes advance the generation.
const prefixes = new WeakMap<Session, { surface: Session['surface']; generation: number; cut: number; end: number }>();

function selection(session: Session, measurement: NativeSurfaceMeasurement, retainTokens: number) {
  if (measurement.nodes.length === 0) return null;
  const projection = session.surface;
  const { nodes: surface, contentGeneration: generation } = projection;
  const tail = pricedTail(measurement, retainTokens);
  const prefix = prefixes.get(session);
  const offset = prefix && prefix.surface === projection && prefix.generation === generation && prefix.cut <= tail
    && surface[prefix.cut - 1] === prefix.end ? prefix.cut : 0;
  const length = tail - offset;
  const first = session.eventAt(surface[0])?.type === 'system/message' ? 1 : 0;
  if (tail <= first) {
    assertMeasuredSurface(surface, measurement);
    return null;
  }
  const delta = (index: number) => {
    const event = session.eventAt(surface[offset + index]);
    if (event === undefined) throw new Error('tool-pairing balance: surface event is missing');
    return eventDelta(event);
  };
  const range = (balanced: number): NativeRange | null => {
    assertMeasuredSurface(session.surface.nodes, measurement);
    if (!Number.isSafeInteger(balanced) || balanced > length) throw new Error('tool-pairing balance: invalid cut');
    if (balanced < 0) throw new Error('tool-pairing balance: tool result has no preceding open call');
    // Inspect the suffix only after the cancellable balance pass.
    const unread = unreadStep(session, surface);
    const cut = answeredCut(session, surface, Math.min(offset + balanced, unread ?? surface.length), first, unread);
    if (cut >= 8192 && Number.isSafeInteger(generation) && generation >= 0
      && projection === session.surface && generation === projection.contentGeneration) {
      prefixes.set(session, { surface: projection, generation, cut, end: surface[cut - 1] });
    }
    return cut <= first ? null : { start: surface[first], end: surface[cut - 1] };
  };
  return { length, delta, range };
}

/**
 * Select a range exactly like compaction-basic's private
 * `selectCompactableRange(session, measurement, retainTokens, true)`:
 * accumulate from the tail until the native retain budget is met, move the cut
 * back to a balanced, answered position before unread tool results, and start after the system node.
 *
 * This is a compatibility shim for the missing public "manual compaction"
 * trigger. The retention value comes from the backend config; the plugin adds
 * no keep-turns/min-free knobs of its own.
 */
export function selectNativeRetentionRange(
  session: Session,
  measurement: NativeSurfaceMeasurement,
  retainTokens: number,
): NativeRange | null {
  const plan = selection(session, measurement, retainTokens);
  return plan && plan.range(compute(plan));
}

/** Keep short selections synchronous. Slice mandatory event reads, never clone messages. */
export function planRetention(
  ctx: object, session: Session, measurement: NativeSurfaceMeasurement, retainTokens: number, signal: AbortSignal,
  lifetime: AbortSignal,
): NativeRange | null | (() => Promise<NativeRange | null>) {
  const plan = selection(session, measurement, retainTokens);
  if (!plan || plan.length < 65_536) return plan && plan.range(compute(plan));
  return async () => {
    const pending = AbortSignal.any([signal, lifetime]);
    pending.throwIfAborted();
    const local = async () => {
      let state = { open: 0, balanced: 0 };
      for (let i = 0; i < plan.length && state.open >= 0; i += 8192) {
        if (i) await setImmediate();
        pending.throwIfAborted();
        state = fold(plan, i, Math.min(i + 8192, plan.length), state);
      }
      return plan.range(state.balanced);
    };
    // Bound scratch space even for pathological histories.
    if (plan.length > 1_000_000) return local();
    let deltas: Float64Array | undefined;
    const reply = await runCompute<number>(ctx, 'compact', undefined, {
      owner: session.id, signal: pending, bytes: plan.length * Float64Array.BYTES_PER_ELEMENT + 1024,
      async prepare(revoked) {
        const input = deltas = new Float64Array(plan.length);
        let changes = 0;
        for (let i = 0; i < input.length; i++) {
          if (i && i % 8192 === 0) {
            await setImmediate();
            if (revoked()) return;
          }
          input[i] = plan.delta(i);
          if (input[i] !== 0) changes++;
        }
        if (changes >= 8192) return {payload: input, transfer: [input.buffer]};
      },
    });
    pending.throwIfAborted();
    if (reply) return plan.range(reply.value);
    // No admission, or a failed Worker already owns the buffer: read in bounded slices.
    return deltas?.length ? plan.range(compute(deltas)) : local();
  };
}
