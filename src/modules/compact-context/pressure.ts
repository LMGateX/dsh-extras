// Adapted from dsh-tool-compact-context; original MIT license retained in NOTICE.txt.
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-token-meter';
import type { Session } from '@deepseek-ai/dsh-session';

/** Where an occupancy figure came from. */
export type PressureSource = 'provider' | 'surface' | 'unknown';

/** The newest next-request occupancy reading. */
export interface PressureReading {
  readonly tokens?: number;
  readonly window?: number;
  readonly source: PressureSource;
}

/** Heuristic composition of the next request. */
export interface BreakdownReading {
  readonly systemTokens: number;
  readonly toolsTokens: number;
  readonly messageTokens: number;
}

/** Read only the selected hot State Map cell. A stopped unit still exposes its
 * accepted prefix, not a current reading, even when the outer cut is current. */
function currentProjection<K extends 'contextPressure' | 'contextBreakdown'>(ctx: Context, session: Session, key: K) {
  const cut = ctx.get('sessionProjections')?.getProjections(session, [key]);
  const meta = cut?.meta[key];
  if (!cut || !meta?.registered || meta.error || meta.seq !== cut.asOfSeq || cut.asOfSeq !== session.seq - 1) return undefined;
  return cut.values[key];
}

/** The optional hint reads only the selected projection, never the whole surface.
 * Explicit tool reads may fall back to a native measurement without route capacity. */
export function readPressure(
  ctx: Context,
  session: Session,
  options: { readonly measure?: boolean } = {},
): PressureReading {
  try {
    const value = currentProjection(ctx, session, 'contextPressure');
    const tokens = value?.projectedTokens ?? value?.pressureTokens;
    const window = value?.contextWindow;
    if (typeof tokens === 'number' && tokens >= 0 && typeof window === 'number' && window > 0) {
      return { tokens, window, source: 'provider' };
    }
    if (typeof tokens === 'number' && tokens >= 0) {
      return { tokens, source: 'provider' };
    }
  } catch {
    // Missing or failed projection service; explicit callers may still measure.
  }
  if (options.measure === false) return { source: 'unknown' };
  try {
    const measured = ctx.tokenMeter.measure(session);
    const tokens = typeof measured?.surfaceTokens === 'number' ? measured.surfaceTokens : measured?.totalTokens;
    if (typeof tokens === 'number' && tokens >= 0) return { tokens, source: 'surface' };
  } catch {
    // A measurement failure must not make prompt assembly fail.
  }
  return { source: 'unknown' };
}

/**
 * Read the heuristic system/tools/messages composition, when the composition
 * registers that projection. This is an estimate, not a billing record.
 */
export function readBreakdown(ctx: Context, session: Session): BreakdownReading | undefined {
  try {
    const value = currentProjection(ctx, session, 'contextBreakdown');
    if (value === undefined) return undefined;
    return {
      systemTokens: typeof value.systemTokens === 'number' ? value.systemTokens : 0,
      toolsTokens: typeof value.toolsTokens === 'number' ? value.toolsTokens : 0,
      messageTokens: typeof value.messageTokens === 'number' ? value.messageTokens : 0,
    };
  } catch {
    return undefined;
  }
}

/** Quantized percentage of the window in use, or undefined when unknown. */
export function pressurePercent(pressure: PressureReading, step: number): number | undefined {
  if (typeof pressure.tokens !== 'number' || typeof pressure.window !== 'number' || pressure.window <= 0) {
    return undefined;
  }
  const raw = Math.round((pressure.tokens / pressure.window) * 100 / step) * step;
  return Math.max(0, Math.min(100, raw));
}

/**
 * The optional runtime-context line. It is deliberately quantized: runtime
 * context snapshots are appended when their text changes, so a per-step
 * percentage would append a message every step.
 */
export function pressureText(
  pressure: PressureReading,
  config: { notifyAtRatio: number; pressureStep: number },
  toolAvailable = true,
): string {
  const percent = pressurePercent(pressure, config.pressureStep);
  if (percent === undefined) return '';
  if (typeof pressure.tokens === 'number' && typeof pressure.window === 'number') {
    if (pressure.tokens / pressure.window < config.notifyAtRatio) return '';
  }
  const advice = toolAvailable
    ? ' A compact_context tool can condense older history if the remaining work needs more room.'
    : '';
  return `Estimated context use: ~${String(percent)}% of the window.${advice}`;
}
