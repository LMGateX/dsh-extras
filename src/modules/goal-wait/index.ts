// Adapted from dsh-goal-wait-gate; original MIT license retained in NOTICE.txt.
/**
 * dsh-goal-wait-gate: withhold automatic goal continuation while the owning
 * agent still has live background work.
 *
 * Activation keeps the official driver and toggles only process-local goal
 * activation. Replacement/off use a runtime-only audited native ownership
 * coordinator; no package/profile mutation or unconditional bundle patch.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-goal'
import type {} from '@deepseek-ai/dsh-jobs'
import type { Session } from '@deepseek-ai/dsh-session'
import type { FeatureAdmission } from '../../types.ts'
import { Config, resolveConfig, stopOnCyberPolicyEnabled, type Strategy } from './config.ts'
import { createGoalMode } from './mode.ts'

/** Registered plugin name. */
export const name = 'extras-goal-wait'

/** Services this plugin cannot work without. */
export const inject = ['agents', 'goals']

export { Config, resolveConfig } from './config.ts'

export interface GoalWaitRuntimeStatus {
  capabilities: {
    continuation: { phase: 'active' | 'disabled' | 'unavailable'; reason?: string }
    cyberPolicyStop: { phase: 'active' | 'disabled' | 'unavailable'; reason?: string }
  }
  details: { goalWait: { requested: Strategy; mounted: 'replacement-port' | 'host-driver+gate' | 'host-driver' | 'none'; fallback?: string; host?: { distribution: string; cordis: string; driverSha256: string } } }
}
const runtimeStates = new WeakMap<Context['fiber'], () => GoalWaitRuntimeStatus>()
/** Side-effect-free status for the exact feature fiber; never user config or a global HOME file. */
export function runtimeStatus(ctx: Context): GoalWaitRuntimeStatus {
  const read = runtimeStates.get(ctx.fiber)
  return structuredClone(read?.() ?? { capabilities: { continuation: { phase: 'disabled' }, cyberPolicyStop: { phase: 'disabled' } }, details: { goalWait: { requested: 'activation', mounted: 'none' } } })
}

/**
 * Mount the gate.
 *
 * @param ctx - the plugin context carrying the agent registry and goal service.
 * @param config - gate policy; defaults hold on every available signal.
 */
export function apply(ctx: Context, config: Config = {}, admits?: FeatureAdmission): void {
  let resolved = resolveConfig(config)
  const readPolicy = () => {
    try { resolved = resolveConfig(config) } catch (error) {
      ctx.logger.warn(`goal-wait-gate: invalid live policy ignored: ${error instanceof Error ? error.message : String(error)}`)
    }
    return resolved
  }
  let closed = false
  const pending = new WeakMap<Agent, { id: string; revision: number }>()
  const seenThrough = new WeakMap<Session, number>()
  const observeSession = (session: Session) => {
    if (!seenThrough.has(session)) seenThrough.set(session, session.seq - 1)
  }
  // Other already queued checkpoints (such as Job settlement) must not
  // release an owned hold and change the revision before the stop can commit.
  const mode = createGoalMode(ctx, readPolicy, agent => !pending.has(agent))
  const evaluate = mode.evaluate
  ctx.effect(() => () => { closed = true })
  // Parent unload begins before Cordis runs child disposers. Fence the whole
  // fiber ancestry, not only this feature fiber, before any durable write.
  const activeAncestry = () => {
    let fiber = ctx.fiber
    const seen = new Set<typeof fiber>()
    while (!seen.has(fiber)) {
      if (fiber.isDisposed || !fiber.isReady) return false
      seen.add(fiber)
      fiber = fiber.parent.fiber
    }
    return fiber.id === 0 && fiber.parent.fiber === fiber
  }
  const stopRequested = () => stopOnCyberPolicyEnabled(config) && (admits?.('stopOnCyberPolicy', true) ?? true)
  const liveScope = () => !closed && activeAncestry()
  const rootService = () => {
    const service = ctx.get('subagents')
    return typeof service?.rootOf === 'function' ? service : undefined
  }
  const stopEnabled = () => mode.hostVerified() && stopRequested() && liveScope()
  runtimeStates.set(ctx.fiber, () => {
    const state = mode.status()
    const cyberPolicyStop: GoalWaitRuntimeStatus['capabilities']['cyberPolicyStop'] = !liveScope() || !stopRequested() ? { phase: 'disabled' }
      : !mode.hostVerified() ? { phase: 'unavailable', reason: 'Verified native host required.' }
      : !rootService() ? { phase: 'unavailable', reason: 'Root agent identity service required.' }
      : { phase: 'active' }
    return { ...state, capabilities: { ...state.capabilities, cyberPolicyStop } }
  })
  ctx.effect(() => () => { runtimeStates.delete(ctx.fiber) })
  ;(ctx.on as any)('loader/volatile-update', () => { void mode.refresh() })
  const stopPending = (agent: Agent) => {
    const ref = pending.get(agent)
    if (!ref) return
    pending.delete(agent)
    try {
      if (!stopEnabled()) return
      if (ctx.agents.get(agent.id) !== agent || rootService()?.rootOf(agent) !== agent) return
      const goal = ctx.goals.get(agent)
      if (!goal || goal.phase !== 'active' || goal.id !== ref.id || goal.revision !== ref.revision) return
      ctx.goals.block(agent, { id: goal.id, revision: goal.revision }, {
        code: 'cyber-policy-refusal', message: 'Goal stopped after a cyber-policy content refusal.',
      })
    } catch { /* A concurrent goal change or missing host evidence fails closed. */ }
  }
  // Terminal session data retains the original LLM failure even when inbox
  // cleanup reports a different agent/error. Never expose its message.
  ctx.on('agent/created', ({ agent }) => { observeSession(agent.session); return undefined })
  ctx.on('session/event', (session, event) => {
    try {
      if (event.type !== 'turn/end' || event.data.reason.kind !== 'error') return
      const failure = event.data.reason.error
      if ((failure.code !== 'PI_AI_ERROR' && failure.code !== 'CONTENT_REFUSED') || !failure.message.startsWith('cyber_policy:')) return
      const cursor = seenThrough.get(session)
      if (cursor === undefined || event.seq <= cursor || !session.isOwnSeq(event.seq)) return
      // A redelivered terminal event cannot adopt a later human-owned revision.
      seenThrough.set(session, event.seq)
      if (!stopEnabled()) return
      const agent = ctx.agents.get(session.id)
      if (!agent || agent.session !== session || pending.has(agent) || rootService()?.rootOf(agent) !== agent) return
      const goal = ctx.goals.get(agent)
      if (!goal || goal.phase !== 'active') return
      pending.set(agent, { id: goal.id, revision: goal.revision })
      // Session publication forbids reentrant appends. A microtask runs after
      // publication if idle was not reached synchronously.
      queueMicrotask(() => {
        if (!pending.has(agent)) return
        stopPending(agent)
        if (liveScope()) evaluate(agent)
      })
    } catch { /* Missing host evidence fails closed. */ }
  })
  ctx.logger.info(
    `goal-wait-gate: mounted (waitForJobs=${resolved.waitForJobs}, waitForSubagents=${resolved.waitForSubagents}, maxHoldMs=${resolved.maxHoldMs})`,
  )

  // Primary checkpoint: the turn loop awaits this before the agent turns idle,
  // so the goal is already gated when the official driver's idle check runs.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    evaluate(agent)
  })

  // Safety net for turn shapes that end without turn-stopping.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    stopPending(agent)
    evaluate(agent)
  }, { prepend: true })

  // A goal created, edited, or resumed while live work is already pending must
  // not start an empty round: the official driver turns `goal/changed` into a
  // drive request, so this listener runs before its own.
  ctx.on('goal/changed', ({ agent }) => {
    evaluate(agent)
  }, { prepend: true })

  // A disposed agent's session may be resumed later as a fresh agent; the old
  // bookkeeping must not leak into it.
  ctx.on('agent/disposed', ({ agent }) => {
    pending.delete(agent)
    mode.forget(agent)
    const ancestors: (typeof agent)[] = []
    const visited = new Set<string>()
    let child = agent
    while (child.session.header.origin === 'subagent') {
      const id = child.session.header.parentSession
      if (id === undefined || visited.has(id)) break
      visited.add(id)
      const parent = ctx.agents.get(id)
      if (parent === undefined) break
      ancestors.push(parent); child = parent
    }
    queueMicrotask(() => {
      for (const parent of ancestors) if (ctx.agents.get(parent.id) === parent) evaluate(parent)
    })
  })

  // Unloading the gate restores official behavior: re-arm the goals it holds.
  ctx.effect(() => () => mode.dispose(), 'goal-wait mode teardown')
  const jobs = ctx.get('jobs')
  if (jobs?.events !== undefined) {
    let closed = false
    const stop = jobs.events.subscribe({ owners: 'all' }, event => {
      if (!('job' in event) || event.job.owner === undefined || !['registered', 'settled', 'stopping', 'removed'].includes(event.type)) return
      const owner = event.job.owner
      // Let the host finish notice delivery before rechecking continuation.
      queueMicrotask(() => {
        if (closed) return
        const agent = ctx.agents.get(owner)
        if (agent !== undefined) evaluate(agent)
      })
    })
    ctx.effect(() => () => { closed = true; stop() })
  }
  for (const agent of ctx.agents.list()) { observeSession(agent.session); evaluate(agent) }
}

/** Mountable plugin value, also usable from tests and manual compositions. */
export const goalWaitGate = { name, inject, apply, Config, runtimeStatus }
