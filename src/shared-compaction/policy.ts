/*!
 * Adapted from dsh-tool-compact-context
 *
 * MIT License
 *
 * Copyright (c) 2026 dsh-tool-compact-context contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';

/**
 * Structural view of the mounted compaction backend's resolved config.
 * Reading this field is a best-effort probe: only the shipped basic backend
 * exposes it, and the seam itself does not require it.
 */
export interface BackendConfigLike {
  readonly thresholdRatio?: number;
  readonly headroomTokens?: number;
  readonly retainTail?: boolean;
  readonly retainRatio?: number;
  readonly retainTokens?: number;
  readonly maxTokens?: number;
  readonly minSummaryTokens?: number;
  readonly summarizationProvider?: string;
  readonly summarizationModel?: string;
  readonly auto?: boolean;
  readonly modelPolicies?: readonly ModelPolicyLike[];
}

/** One exact provider/model override inside the backend config. */
export interface ModelPolicyLike extends BackendConfigLike {
  readonly provider: string;
  readonly model: string;
}

/** What the status tool can say about current compaction policy. */
export interface PolicyReading {
  readonly known: boolean;
  readonly backend: string;
  readonly auto?: boolean;
  readonly thresholdTokens?: number;
  readonly thresholdRatio?: number;
  readonly retainTokens?: number;
  readonly invalidReason?: string;
}

/** The routed model pair, from the latest header or the agent options. */
function routeOf(session: Session, agent: Agent): { provider: string; model: string; maxTokens?: number } | undefined {
  const header = typeof session.requestHeader === 'function' ? session.requestHeader()?.config : undefined;
  if (header !== undefined && header.provider.length > 0 && header.model.length > 0) {
    return { provider: header.provider, model: header.model, maxTokens: header.maxTokens };
  }
  const provider = agent.options.provider;
  const model = agent.options.model;
  if (provider !== undefined && provider.length > 0 && model !== undefined && model.length > 0) {
    return { provider, model };
  }
  return undefined;
}

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function validRatio(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= 1;
}

/**
 * Report the effective automatic-compaction policy for the current route.
 *
 * The canonical policy still lives in the backend: this only reproduces the
 * basic backend's documented `floor(min(W * ratio, W - headroom))`
 * formula so a model that asks for a reading does not have to guess. Any
 * missing fact produces `known: false` or an `invalidReason`, never an
 * invented number.
 */
export async function readPolicy(
  ctx: Pick<Context, 'compaction' | 'llm'>,
  session: Session,
  agent: Agent,
  pressure: { readonly window?: number },
  signal: AbortSignal,
): Promise<PolicyReading> {
  const engine = ctx.compaction as unknown as {
    readonly config?: BackendConfigLike;
    readonly constructor?: { readonly name?: string };
  };
  if (engine === undefined || engine === null) {
    return { known: false, backend: 'unavailable', invalidReason: 'no compaction backend is available for this agent' };
  }
  const backend = engine.constructor?.name ?? 'compaction';
  const raw = engine.config;
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return { known: false, backend };
  }
  const route = routeOf(session, agent);
  if (route === undefined) {
    return { known: false, backend, invalidReason: 'no routed provider/model is available yet' };
  }
  const override = raw.modelPolicies?.find((entry) => entry.provider === route.provider && entry.model === route.model);
  const ratio = override?.thresholdRatio ?? raw.thresholdRatio;
  const headroom = override?.headroomTokens ?? raw.headroomTokens;
  // Basic resolves cap-from-headroom and min-from-cap at load time, including
  // exact model overrides. Do not reconstruct them from Extras defaults.
  const maxTokens = override?.maxTokens ?? raw.maxTokens;
  const minSummaryTokens = override?.minSummaryTokens ?? raw.minSummaryTokens;
  const summary = override?.summarizationProvider !== undefined || override?.summarizationModel !== undefined ? override : raw;
  const retainTail = override?.retainTail ?? raw.retainTail;
  // Either form of override replaces the entire inherited retention choice.
  const retention = override?.retainTokens !== undefined || override?.retainRatio !== undefined ? override : raw;
  const unknown = { known: false, backend,
    invalidReason: 'the mounted backend config does not expose the resolved basic policy fields' };
  if (typeof raw.auto !== 'boolean' || typeof retainTail !== 'boolean'
    || !validRatio(ratio) || !tokenCount(headroom)
    || !tokenCount(maxTokens) || !tokenCount(minSummaryTokens) || minSummaryTokens === 0 || minSummaryTokens > maxTokens
    || typeof summary.summarizationProvider !== 'string' || typeof summary.summarizationModel !== 'string'
    || (summary.summarizationProvider.length === 0) !== (summary.summarizationModel.length === 0)) return unknown;

  const policy = { known: true, backend, auto: raw.auto, thresholdRatio: ratio };
  const proportional = retainTail && retention.retainTokens === undefined;
  let window = pressure.window;
  let output = route.maxTokens;
  if (window === undefined || (proportional && output === undefined)) {
    try {
      const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal);
      window ??= info.context?.contextWindow;
      // A successful lookup with no declared cap reserves nothing in Basic.
      output ??= info.defaultMaxTokens ?? 0;
    } catch {
      // A failed lookup is not proof of a zero reservation.
    }
  }
  if (!tokenCount(window) || window === 0) {
    return { ...policy, invalidReason: 'context window is unknown for this route' };
  }
  if (headroom >= window) {
    return { ...policy, invalidReason: 'headroom exhausts the context window, leaving no pressure budget' };
  }
  const thresholdTokens = Math.floor(Math.min(window * ratio, window - headroom));
  const trigger = { ...policy, thresholdTokens };
  if (summary.summarizationProvider.length === 0) {
    // Mirror Basic’s fittedOutputCap: keep a quarter of the room, up to 32K,
    // for estimation error. A separate summary route has its own capacity.
    const room = window - thresholdTokens;
    const fitted = Math.min(maxTokens, Math.floor(room - Math.min(32_768, room / 4)));
    if (fitted < minSummaryTokens) {
      return { ...trigger, invalidReason: `the trigger leaves at most ${fitted} summary output tokens, fewer than minSummaryTokens (${minSummaryTokens})` };
    }
  }
  // Quoted dialogue belongs to the checkpoint, not the original tail.
  if (!retainTail) return { ...trigger, retainTokens: 0 };
  let retainTokens = retention.retainTokens;
  if (retainTokens === undefined) {
    if (!validRatio(retention.retainRatio)) return unknown;
    if (!tokenCount(output)) {
      return { ...trigger, invalidReason: 'the output reservation for retainRatio is unknown' };
    }
    if (output >= window) {
      return { ...trigger, invalidReason: 'the output reservation leaves no message budget for retainRatio' };
    }
    retainTokens = Math.floor((window - output) * retention.retainRatio);
  }
  if (!tokenCount(retainTokens)) return unknown;
  if (retainTokens >= thresholdTokens) {
    return { ...trigger, retainTokens, invalidReason: 'the retained tail is not smaller than the threshold; the backend would reject this policy' };
  }
  return { ...trigger, retainTokens };
}
