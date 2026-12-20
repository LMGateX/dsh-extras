import { symbols, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import { toolPairingBalancedAfter, toolPairingBalancedBefore, type CompactionResult } from '@deepseek-ai/dsh-compaction';
import { SessionLogOffset, type Session } from '@deepseek-ai/dsh-session';
import { readPolicy } from './policy.ts';
import { nativeKeepFrom } from './retention.ts';
import { compactionScopeFor } from './scope.ts';

export interface PreparedRetryRegion {
  /** Revalidate synchronously before issuing the single native transaction. */
  run(signal: AbortSignal): Promise<CompactionResult | undefined>;
}

function original<T extends object>(service: T): T {
  return (Reflect.get(service, symbols.original) as T | undefined) ?? service;
}

function servicesFor(agent: Agent) {
  const resolved = compactionScopeFor(agent);
  if (!resolved?.compaction) return undefined;
  const { scope, compaction } = resolved;
  const engine = original(compaction);
  // The preset registry locates the engine, not its dependencies. Resolve
  // the exact active Cordis provision, then read the provider’s injected
  // meter and LLM as Basic itself does. Sibling provisions may differ.
  const store = scope.reflect.store;
  const providers = Object.getOwnPropertySymbols(store).flatMap(key => {
    const impl = store[key];
    if (impl?.name !== 'compaction' || !impl.value || original(impl.value) !== engine) return [];
    const active = impl.ctx.get('compaction');
    return active && original(active) === engine ? [impl.ctx] : [];
  });
  if (providers.length !== 1) return undefined;
  const owner = providers[0]!;
  const { tokenMeter, llm } = owner;
  return tokenMeter && llm ? { scope, owner, compaction, tokenMeter, llm } : undefined;
}

function openStep(host: Context, agent: Agent, session: Session, turn: number) {
  const registry = host.get('agents');
  if (agent.status !== 'running' || agent.session !== session || registry?.get(session.id) !== agent) return undefined;
  const { lastTurn, openTurnStartSeq, lastStepStartSeq, lastStepBoundary } = registry.turnBoundaryOf(session);
  if (lastTurn !== turn || openTurnStartSeq === null || lastStepStartSeq === null
    || openTurnStartSeq >= lastStepStartSeq || lastStepBoundary?.kind !== 'start'
    || lastStepBoundary.seq !== lastStepStartSeq || !session.isOwnSeq(openTurnStartSeq)
    || !session.isOwnSeq(lastStepStartSeq)) return undefined;
  return { turnStart: openTurnStartSeq, stepStart: lastStepStartSeq };
}

/** Prepare a read-only older prefix for a proven live native retry. */
export async function prepareRetryRegion(
  host: Context, agent: Agent, turn: number, step: number, signal: AbortSignal,
): Promise<PreparedRetryRegion | undefined> {
  try {
    if (signal.aborted) return undefined;
    const session = agent.session;
    const boundary = openStep(host, agent, session, turn);
    const services = servicesFor(agent);
    const header = session.requestHeader();
    if (!boundary || !services || !header?.config.provider || !header.config.model) return undefined;
    const engine = original(services.compaction) as BasicCompactionEngine;
    if (engine.config?.auto !== true) return undefined;
    const frontier = session.seq;
    const surface = session.surface;
    const nodes = [...surface.nodes];
    const generation = surface.contentGeneration;
    const first = nodes.length > 0 && surface.systemNodes[0]?.seq === nodes[0] ? 1 : 0;
    // Surface order is authoritative. A replacement can have a newer seq at
    // an older position: stop at the first node that cannot be proved older.
    const currentTurnFrom = nodes.findIndex((seq, index) => index >= first && seq >= boundary.turnStart);
    if (currentTurnFrom <= first) return undefined;

    const [{ BasicCompactionEngine }, [turnEvent], [stepEvent]] = await Promise.all([
      import('@deepseek-ai/dsh-compaction-basic'),
      session.readEvents(SessionLogOffset(boundary.turnStart), SessionLogOffset(boundary.turnStart + 1)),
      session.readEvents(SessionLogOffset(boundary.stepStart), SessionLogOffset(boundary.stepStart + 1)),
    ]);
    if (turnEvent?.type !== 'turn/start' || turnEvent.seq !== boundary.turnStart || turnEvent.data.turn !== turn
      || stepEvent?.type !== 'step/start' || stepEvent.seq !== boundary.stepStart
      || stepEvent.data.turn !== turn || stepEvent.data.step !== step) return undefined;
    const native = BasicCompactionEngine.prototype;
    const compactRegion = native.compactRegion;
    const config = engine.config;
    const verifies = () => {
      if (signal.aborted || session.seq !== frontier || engine.config !== config || config.auto !== true
        || Object.getPrototypeOf(engine) !== native || engine.compactRegion !== compactRegion) return false;
      const current = openStep(host, agent, session, turn);
      if (current?.turnStart !== boundary.turnStart || current.stepStart !== boundary.stepStart) return false;
      const active = servicesFor(agent);
      if (!active || active.scope !== services.scope || active.owner !== services.owner || original(active.compaction) !== engine
        || original(active.tokenMeter) !== original(services.tokenMeter) || original(active.llm) !== original(services.llm)) return false;
      const liveSurface = session.surface;
      return liveSurface.contentGeneration === generation && liveSurface.nodes.length === nodes.length
        && liveSurface.nodes.every((seq, index) => seq === nodes[index]);
    };
    if (!verifies()) return undefined;
    // This reads Basic's exact routed retention once, not its pressure/pruning path.
    const policy = await readPolicy(services, session, agent, {}, signal);
    const { retainTokens, thresholdTokens } = policy;
    if (!policy.known || policy.auto !== true || policy.invalidReason !== undefined
      || retainTokens === undefined || !Number.isSafeInteger(retainTokens) || retainTokens < 0
      || thresholdTokens === undefined || !Number.isSafeInteger(thresholdTokens) || retainTokens >= thresholdTokens
      || !verifies()) return undefined;
    const measurement = services.tokenMeter.measure(session, header);
    const start = nodes[first]!;
    if (!toolPairingBalancedBefore(session, start)) return undefined;
    let keepFrom = Math.min(currentTurnFrom, nativeKeepFrom(nodes, measurement, retainTokens));
    while (keepFrom > first && !toolPairingBalancedAfter(session, nodes[keepFrom - 1]!)) keepFrom -= 1;
    if (keepFrom <= first) return undefined;
    const end = nodes[keepFrom - 1]!;
    let used = false;
    return {
      async run(runSignal) {
        // All remaining admission and submission are adjacent in this tick.
        try {
          if (used || runSignal.aborted || !verifies()) return undefined;
        } catch { return undefined; }
        if (runSignal.aborted || signal.aborted) return undefined;
        used = true;
        return services.compaction.compactRegion(start, end, agent, runSignal);
      },
    };
  } catch {
    // Unknown engine, stale projection or unpriceable surface: no transaction started.
    return undefined;
  }
}
