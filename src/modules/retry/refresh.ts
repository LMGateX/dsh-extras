import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmFailure } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-llm-retry';
import { snapshotJsonValue } from '@deepseek-ai/dsh-util-values';
import { SessionLogOffset, type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import { allowsRefresh } from './matcher.ts';
import { compactBeforeRetry } from './compaction.ts';
import type { EffectiveRefreshMode } from '../../retry-refresh-mode.ts';

interface Policy {
  mode: EffectiveRefreshMode;
  providers: readonly string[];
  codes: readonly string[];
  upstream: readonly string[];
  mappings: readonly string[];
}
interface Attempt { provider: string; upstream?: string; failure?: LlmFailure }

function matchesError(policy: Policy, failure: LlmFailure, upstream?: string): boolean {
  return allowsRefresh(failure) && (policy.codes.includes(failure.code)
    || upstream !== undefined && policy.upstream.includes(upstream) && policy.mappings.includes(upstream));
}
interface Step {
  signal: AbortSignal;
  turn: number;
  step: number;
  entered: boolean;
  attempt?: Attempt;
  clock?: { provider: string; iso: string };
  strategy?: 'time' | 'compact';
  awaiting?: { from: number; failure: LlmFailure; provider: string; policyKey: string; maxRetries: number;
    plan?: SessionEvent<'llm/retry'>; started?: SessionEvent<'llm/retry-started'>; invalid: boolean };
}

/** Single appends lack a batch publication marker in 0.4.0-alpha.2. Verify the two exact committed log positions. */
async function committedRetryPair(session: Session, awaiting: NonNullable<Step['awaiting']>): Promise<boolean> {
  const { plan, started } = awaiting;
  if (!plan || !started || plan.seq >= started.seq || started.seq >= session.seq) return false;
  try {
    const [scheduled, admitted] = await Promise.all([plan, started].map(event =>
      session.readEvents(SessionLogOffset(event.seq), SessionLogOffset(event.seq + 1))));
    return isDeepStrictEqual(scheduled?.[0], plan) && isDeepStrictEqual(admitted?.[0], started) && !awaiting.invalid;
  } catch { return false; }
}

/** Change the context for a stock retry, never own its retry decision. */
export function mountRetryRefresh(ctx: Context, readPolicy: () => Policy) {
  let steps = new WeakMap<Agent, Step>();
  let manualTurns = new WeakMap<Agent, number>();
  let live = true;
  ctx.effect(() => () => { live = false; }, 'retry-refresh: fence pending attempts');
  const enabledFor = (policy: Policy, provider: string) =>
    live && policy.mode !== 'off' && (!policy.providers.length || policy.providers.includes(provider));

  ctx.inject?.(['agents', 'systemPrompt'], scope => {
    let attached = true;
    const compactions = new Map<Agent, { admitted: () => boolean; abort: AbortController; settled: Promise<void> }>();
    scope.effect(() => async () => {
      attached = false;
      steps = new WeakMap();
      manualTurns = new WeakMap();
      const pending = [...compactions.values()];
      for (const work of pending) work.abort.abort();
      await Promise.allSettled(pending.map(work => work.settled));
    }, 'retry-refresh: fence detached services');
    // An accepted disable removes a sampled value even if no request reads
    // context before the feature is enabled again. The root targets this
    // feature fiber, not the optional-service child created by inject().
    const removePolicyListener = ctx.on('loader/volatile-update', () => {
      const policy = readPolicy();
      for (const agent of scope.agents.list()) {
        const current = steps.get(agent);
        if (current?.clock && (policy.mode !== 'time' || !enabledFor(policy, current.clock.provider))) current.clock = undefined;
      }
      for (const work of compactions.values()) {
        if (!work.admitted()) work.abort.abort();
      }
    });
    scope.effect(() => removePolicyListener, 'retry-refresh: unregister accepted-policy observer');
    scope.on('agent/pre-step', async ({ agent, turn, step, signal, messages }, next) => {
      const decision = await next();
      if (!attached || !live || signal.aborted || decision.kind !== 'enter') return decision;
      // The API session controller adds this source to the built-in message union at runtime.
      const isManualRetry = (msg: { source: { kind: string } }) => msg.source.kind === 'retry';
      if (messages.some(isManualRetry) || decision.messages.some(isManualRetry)) {
        manualTurns.set(agent, turn);
      }
      steps.delete(agent);
      if (manualTurns.get(agent) !== turn) steps.set(agent, { signal, turn, step, entered: false });
      return decision;
    }, { prepend: true });

    scope.on('session/event', (session, event) => {
      if (event.type !== 'step/start' && event.type !== 'step/end' && event.type !== 'turn/end'
        && event.type !== 'llm/retry' && event.type !== 'llm/retry-started') return;
      const agent = scope.agents.get(session.id);
      if (!agent || agent.session !== session || !session.isOwnSeq(event.seq) || event.seq >= session.seq) return;
      const current = steps.get(agent);
      if (!current) return;
      if (event.type === 'step/start') {
        if (event.data.turn === current.turn && event.data.step === current.step) current.entered = true;
        return;
      }
      if (event.type === 'step/end' || event.type === 'turn/end') {
        if (event.data.turn === current.turn && (event.type === 'turn/end' || event.data.step === current.step)) steps.delete(agent);
        return;
      }
      const awaiting = current.awaiting;
      if (!attached || !live || !awaiting || event.seq < awaiting.from || current.signal.aborted) return;
      const data = event.data;
      if (data.turn !== current.turn || data.step !== current.step) return;
      if (event.type === 'llm/retry') {
        const plan = event.data;
        if (awaiting.plan || plan.mode !== 'normal' || plan.provider !== awaiting.provider || plan.policyKey !== awaiting.policyKey
          || plan.maxRetries !== awaiting.maxRetries || plan.retry < 1 || plan.retry > plan.maxRetries
          || !isDeepStrictEqual(plan.failure, awaiting.failure)) { awaiting.invalid = true; return; }
        awaiting.plan = event;
      } else {
        const plan = awaiting.plan?.data;
        if (!plan || data.retryId !== plan.retryId || data.retry !== plan.retry || awaiting.started) awaiting.invalid = true;
        else awaiting.started = event;
      }
    });
    scope.on('agent/disposed', ({ agent }) => {
      compactions.get(agent)?.abort.abort();
      steps.delete(agent); manualTurns.delete(agent);
    });

    scope.on('agent/request-finish', async ({ agent, turn, step, signal, config: { provider }, reason, retryPolicy }, next) => {
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next();
      const { failure } = reason;
      const current = steps.get(agent);
      if (!attached || !live || !current || current.signal !== signal || current.turn !== turn || current.step !== step
        || retryPolicy?.mode !== 'normal' || signal.aborted) return next();
      const attempt = current.attempt;
      current.attempt = undefined;
      if (attempt?.provider !== provider || !attempt.failure
        || !isDeepStrictEqual(snapshotJsonValue(attempt.failure), failure)) return next();
      const upstream = attempt.upstream;
      // Match the exact 0.4.0-alpha.2 stock policy identity, in addition to the live
      // request stack, sequence floor, and scheduled/started event pair.
      const policyKey = JSON.stringify([retryPolicy.mode, retryPolicy.maxRetries, [...retryPolicy.retryableCodes].sort(),
        retryPolicy.initialDelayMs, retryPolicy.maxDelayMs, retryPolicy.jitterRatio]);
      const awaiting: NonNullable<Step['awaiting']> = {
        from: agent.session.seq, failure, provider, policyKey, maxRetries: retryPolicy.maxRetries, invalid: false,
      };
      current.awaiting = awaiting;
      try {
        const action = await next();
        const active = () => attached && live && !signal.aborted && steps.get(agent) === current && current.awaiting === awaiting;
        if (action?.kind === 'retry' && active() && awaiting.started && !awaiting.invalid) {
          const candidate = () => {
            const policy = readPolicy();
            const enabled = enabledFor(policy, provider);
            if (policy.mode !== 'time' || !enabled) current.clock = undefined;
            return enabled && matchesError(policy, failure, upstream) ? policy.mode : undefined;
          };
          // A post-backoff miss can veto proof work, never authorize an effect.
          if (!candidate() || !await committedRetryPair(agent.session, awaiting) || !active() || awaiting.invalid) return action;
          const mode = candidate();
          if (mode === 'time' && current.strategy !== 'compact') {
            current.strategy = 'time';
            current.clock = { provider, iso: new Date(Date.now()).toISOString() };
          } else if (mode === 'compact' && current.strategy === undefined && !compactions.has(agent)) {
            current.strategy = 'compact';
            const abort = new AbortController();
            const workSignal = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(60_000)]);
            const admitted = () => {
              const accepted = readPolicy();
              return attached && current.awaiting === awaiting && !awaiting.invalid && steps.get(agent) === current
                && scope.agents.get(agent.session.id) === agent && accepted.mode === 'compact'
                && enabledFor(accepted, provider) && matchesError(accepted, failure, upstream);
            };
            // Set ownership before the first possible await or disposal callback.
            const settled = Promise.resolve().then(() => {
              if (!workSignal.aborted && admitted()) return compactBeforeRetry(scope, agent, turn, step, workSignal, admitted);
            });
            compactions.set(agent, { admitted, abort, settled });
            try { await settled; }
            finally { compactions.delete(agent); }
          }
        }
        return action;
      } finally {
        if (current.awaiting === awaiting) current.awaiting = undefined;
      }
    }, { prepend: true });

    scope.systemPrompt.context({
      name: 'dsh-extras-retry-clock', order: 999,
      text: ({ agent, signal, modelSelection }) => {
        const current = agent !== undefined ? steps.get(agent) : undefined;
        if (!attached || !current?.clock || current.signal !== signal || signal.aborted || !modelSelection) return '';
        const policy = readPolicy();
        if (policy.mode !== 'time' || current.clock.provider !== modelSelection.provider || !enabledFor(policy, modelSelection.provider)) {
          current.clock = undefined;
          return '';
        }
        return `Current time reported by the harness: ${current.clock.iso}`;
      },
    });
  });

  return {
    begin(options: GenerateOptions): Attempt | undefined {
      if (!live || !options.signal || !isAgentLoopRequest(options)) return;
      const agent = ctx.get('agents')?.currentInitiator();
      const current = agent !== undefined ? steps.get(agent) : undefined;
      if (!current?.entered || current.signal !== options.signal || agent?.session.id !== options.sessionId) return;
      // Only one marked loop request can be in flight for this step. Replace
      // evidence at its start; never infer an upstream ID from failure wording later.
      return current.attempt = { provider: options.provider };
    },
  };
}
