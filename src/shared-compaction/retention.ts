import type { Session, SessionSeq } from '@deepseek-ai/dsh-session';

/** The priced surface shape needed by the native-retention selector. */
export interface NativeSurfaceMeasurement {
  readonly nodes: readonly {
    readonly seq: SessionSeq;
    readonly tokens: number;
    readonly heuristicTokens: number;
  }[];
}

/** One inclusive surface range. */
export interface NativeRange {
  readonly start: SessionSeq;
  readonly end: SessionSeq;
}

/** Basic keeps an unread, completed tool step together, even at zero retention. */
export function unreadStep(session: Session, surface: readonly SessionSeq[]): number | undefined {
  let results = 0;
  for (let i = surface.length - 1; i >= 0; i--) {
    const event = session.eventAt(surface[i]!);
    if (event?.type === 'tool/result') results++;
    if (event?.type !== 'assistant/message' || session.deriveEventMessage(event) === null) continue;
    if (results === 0) return undefined;
    const calls = event.data.message.content.filter(block => block.type === 'tool-call').length;
    return results === calls ? i : undefined;
  }
  return undefined;
}

/** Move a balanced boundary back over unanswered input, never a tool group. */
export function answeredCut(session: Session, surface: readonly SessionSeq[], cut: number, first: number, unread?: number): number {
  while (cut > first) {
    const event = session.eventAt(surface[cut - 1]!);
    if (!event) throw new Error('compaction: missing surface event');
    if (event.type === 'tool/result' || (event.type === 'assistant/message' && session.deriveEventMessage(event) !== null)
      || (cut === unread && !(event.type === 'user/message' && event.data.source?.kind === 'compact-checkpoint'))) break;
    cut--;
  }
  return cut;
}

/** Price the tail separately from answered-history and pairing constraints. */
export function nativeKeepFrom(
  surface: readonly SessionSeq[],
  measurement: NativeSurfaceMeasurement,
  retainTokens: number,
): number {
  assertMeasuredSurface(surface, measurement);
  return pricedTail(measurement, retainTokens);
}

export function assertMeasuredSurface(surface: readonly SessionSeq[], { nodes }: NativeSurfaceMeasurement): void {
  if (surface.length !== nodes.length) throw new Error('compaction: token-meter surface does not match the current session surface');
  for (let i = 0; i < surface.length; i++) {
    if (surface[i] !== nodes[i]?.seq) throw new Error('compaction: token-meter surface does not match the current session surface');
  }
}

/** Candidate only: verify the entire measured surface before accepting it. */
export function pricedTail(
  { nodes }: NativeSurfaceMeasurement,
  retainTokens: number,
): number {
  if (retainTokens === 0) return nodes.length;
  let accumulated = 0;
  let keepFrom = nodes.length;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    accumulated += nodes[index]!.tokens;
    keepFrom = index;
    if (accumulated >= retainTokens) break;
  }
  return keepFrom;
}
