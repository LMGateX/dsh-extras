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
  { nodes }: NativeSurfaceMeasurement,
  retainTokens: number,
): number {
  if (surface.length !== nodes.length || surface.some((seq, index) => seq !== nodes[index]?.seq)) {
    throw new Error('compaction: token-meter surface does not match the current session surface');
  }
  let accumulated = 0;
  let keepFrom = nodes.length;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    accumulated += nodes[index]!.tokens;
    keepFrom = index;
    if (accumulated >= retainTokens) break;
  }
  return keepFrom;
}
