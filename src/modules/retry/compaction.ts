import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction';
import { prepareRetryRegion } from '../../shared-compaction/retry-region.ts';

/** Await native compaction; a failed commit is not equivalent to a declined summary. */
export async function compactBeforeRetry(
  ctx: Context, agent: Agent, turn: number, step: number, signal: AbortSignal, admitted: () => boolean,
): Promise<void> {
  const session = agent.session;
  let start: typeof session.seq | undefined;
  let generation: number | undefined;
  try {
    const selection = await prepareRetryRegion(ctx, agent, turn, step, signal);
    if (!selection || signal.aborted || !admitted()) return;
    start = session.seq;
    generation = session.surface.replaceGeneration;
    await selection.run(signal);
  } catch (error) {
    // Basic also rejects an unmatched lock written before our transaction.
    // It does not distinguish a concurrent owner from an abandoned marker.
    let unsafe = error instanceof ManualCompactionError && error.code === 'busy';
    if (start !== undefined) {
      try {
        const opened = new Set<string>();
        let summaryWritten = false;
        for (const event of await session.readEvents(start, session.seq)) {
          if (event.type === 'compaction/start') opened.add(event.data.compactionId);
          if (event.type === 'compaction/summary') summaryWritten = true;
          if (event.type === 'compaction/end') opened.delete(event.data.compactionId);
        }
        unsafe ||= opened.size > 0 || summaryWritten || session.surface.replaceGeneration !== generation;
      } catch { unsafe = true; }
    }
    if (unsafe) {
      ctx.logger.warn('retry-compaction: native transaction may have modified history or left an open lock');
      // LOOP still owns cancellation and settlement of the original turn.
      throw new Error('Retry compaction did not close cleanly; inspect the session before retrying.');
    }
    if (!signal.aborted) ctx.logger.warn('retry-compaction: summary unavailable; preserving the original native retry');
  }
}
