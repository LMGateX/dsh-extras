import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmFailure } from '@deepseek-ai/dsh-llm';
import type { LlmRetryEventData } from '@deepseek-ai/dsh-llm-retry';
import { snapshotJsonValue } from '@deepseek-ai/dsh-util-values';
import { allowsRefresh } from './matcher.ts';

type Scheduled = Extract<LlmRetryEventData, { mode: 'normal' }>;
interface Policy {
  enabled: boolean;
  providers: readonly string[];
  codes: readonly string[];
  upstream: readonly string[];
  mappings: readonly string[];
}
interface Attempt { provider: string; upstream?: string; failure?: LlmFailure }
interface Step {
  signal: AbortSignal;
  turn: number;
  step: number;
  entered: boolean;
  attempt?: Attempt;
  clock?: { provider: string; iso: string };
  awaiting?: { from: number; failure: LlmFailure; provider: string; policyKey: string; maxRetries: number;
    plan?: Scheduled; started: boolean; invalid: boolean };
}

/** Observe the stock loop, without writing events, returning a retry decision or invoking a provider. */
export function mountRetryRefresh(ctx: Context, readPolicy: () => Policy) {
  let steps = new WeakMap<Agent, Step>();
  let manualTurns = new WeakMap<Agent, number>();
  let live = true;
  ctx.effect(() => () => { live = false; }, 'retry-refresh: fence pending attempts');
  const enabledFor = (policy: Policy, provider: string) =>
    live && policy.enabled && (!policy.providers.length || policy.providers.includes(provider));

  ctx.inject?.(['agents', 'systemPrompt'], scope => {
    let attached = true;
    scope.effect(() => () => {
      attached = false;
      steps = new WeakMap();
      manualTurns = new WeakMap();
    }, 'retry-refresh: fence detached services');
    // An accepted disable removes a sampled value even if no request reads
    // context before the feature is enabled again.
    scope.on('loader/volatile-update', () => {
      const policy = readPolicy();
      for (const agent of scope.agents.list()) {
        const current = steps.get(agent);
        if (current?.clock && !enabledFor(policy, current.clock.provider)) current.clock = undefined;
      }
    });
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
      const agent = scope.agents.get(session.id);
      if (!agent || agent.session !== session || !session.isOwnSeq(event.seq)) return;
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
      if (event.type !== 'llm/retry' && event.type !== 'llm/retry-started') return;
      const data = event.data;
      if (data.turn !== current.turn || data.step !== current.step) return;
      if (event.type === 'llm/retry') {
        const plan = event.data;
        if (awaiting.plan || plan.mode !== 'normal' || plan.provider !== awaiting.provider || plan.policyKey !== awaiting.policyKey
          || plan.maxRetries !== awaiting.maxRetries || plan.retry < 1 || plan.retry > plan.maxRetries
          || !isDeepStrictEqual(plan.failure, awaiting.failure)) { awaiting.invalid = true; return; }
        awaiting.plan = plan;
      } else {
        const plan = awaiting.plan;
        if (!plan || data.retryId !== plan.retryId || data.retry !== plan.retry || awaiting.started) awaiting.invalid = true;
        else awaiting.started = true;
      }
    });
    scope.on('agent/disposed', ({ agent }) => { steps.delete(agent); manualTurns.delete(agent); });

    scope.on('agent/request-error', async ({ agent, turn, step, signal, provider, failure, retryPolicy }, next) => {
      const current = steps.get(agent);
      if (!attached || !live || !current || current.signal !== signal || current.turn !== turn || current.step !== step
        || retryPolicy?.mode !== 'normal' || signal.aborted) return next();
      const attempt = current.attempt;
      current.attempt = undefined;
      if (attempt?.provider !== provider || !attempt.failure
        || !isDeepStrictEqual(snapshotJsonValue(attempt.failure), failure)) return next();
      const upstream = attempt.upstream;
      // Match the exact rc.4 stock policy identity, in addition to the live
      // request stack, sequence floor, and scheduled/started event pair.
      const policyKey = JSON.stringify([retryPolicy.mode, retryPolicy.maxRetries, [...retryPolicy.retryableCodes].sort(),
        retryPolicy.initialDelayMs, retryPolicy.maxDelayMs, retryPolicy.jitterRatio]);
      const awaiting: NonNullable<Step['awaiting']> = {
        from: agent.session.seq, failure, provider, policyKey, maxRetries: retryPolicy.maxRetries, started: false, invalid: false,
      };
      current.awaiting = awaiting;
      try {
        const action = await next();
       if (attached && live && action?.kind === 'retry' && !signal.aborted && steps.get(agent) === current
          && awaiting.started && !awaiting.invalid) {
          const policy = readPolicy();
          if (!enabledFor(policy, provider)) current.clock = undefined;
          else if (allowsRefresh(failure) && (policy.codes.includes(failure.code)
            || upstream !== undefined && policy.upstream.includes(upstream) && policy.mappings.includes(upstream))) {
            current.clock = { provider, iso: new Date(Date.now()).toISOString() };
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
        if (current.clock.provider !== modelSelection.provider || !enabledFor(readPolicy(), modelSelection.provider)) {
          current.clock = undefined;
          return '';
        }
        return `Current time reported by DeepSeek Harness: ${current.clock.iso}`;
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
