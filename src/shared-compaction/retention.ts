import type { SessionSeq } from '@deepseek-ai/dsh-session';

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

/** Match Basic's tail cut by surface position, including its one-node floor at zero. */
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
  let accumulated = 0;
  let keepFrom = nodes.length;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    accumulated += nodes[index]!.tokens;
    keepFrom = index;
    if (accumulated >= retainTokens) break;
  }
  return keepFrom;
}
