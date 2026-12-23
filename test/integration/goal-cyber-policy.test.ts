import test from 'node:test'
import assert from 'node:assert/strict'
import { createGoalRuntime } from '../modules/goal-wait/native-runtime.ts'
import { createRuntime, llm, load } from '../modules/retry/runtime.ts'
import { until } from './loader-harness.ts'
import { resolveConfig } from '../../src/modules/goal-wait/config.ts'
import * as goalWait from '../../src/modules/goal-wait/index.ts'

test('cyber policy switch defaults off and validates live values', () => {
  assert.equal(resolveConfig().stopOnCyberPolicy, false)
  assert.equal(resolveConfig({ stopOnCyberPolicy: { get: () => true } }).stopOnCyberPolicy, true)
  assert.throws(() => resolveConfig({ stopOnCyberPolicy: 'yes' as any }), /stopOnCyberPolicy/)
})

for (const [name, enabled, subagents, code, message, expected] of [
  ['pi refusal', true, true, 'PI_AI_ERROR', 'cyber_policy: secret example', 'blocked'],
  ['content refusal', true, true, 'CONTENT_REFUSED', 'cyber_policy: private detail', 'blocked'],
  ['disabled', false, true, 'PI_AI_ERROR', 'cyber_policy: secret', 'active'],
  ['missing hierarchy', true, false, 'PI_AI_ERROR', 'cyber_policy: secret', 'active'],
  ['other code', true, true, 'AUTH', 'cyber_policy: secret', 'active'],
  ['wrong prefix', true, true, 'CONTENT_REFUSED', 'other: cyber_policy: secret', 'active'],
  ['wrong case', true, true, 'CONTENT_REFUSED', 'CYBER_POLICY: private detail', 'active'],
] as const) test('terminal root error: ' + name, { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents, config: { strategy: 'activation', stopOnCyberPolicy: enabled } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'verified goal owner')
  const handle = await f.createAgent({ sessionId: 'cyber-' + name.replaceAll(' ', '-'), adapter: { failure: { code, message }, failures: 2 } })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const off = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === handle.agent) { entered.resolve(); await release.promise }
    return next()
  })
  t.after(() => { release.resolve(); off() })
  handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic request' }], source: { kind: 'user' } }))
  await entered.promise
  const checkpoints: string[] = []
  if (name === 'pi refusal') {
    const job = Promise.withResolvers<{ status: string }>()
    t.after(() => job.resolve({ status: 'killed' }))
    const id = f.ctx.jobs.start({ kind: 'workflow', label: 'held while error arrives', owner: handle.agent.id, run: () => ({ done: job.promise, cancel: () => job.resolve({ status: 'killed' }) }) })
    t.after(f.ctx.on('agent/request-finish', ({ agent, reason }: any, next: () => Promise<any>) => {
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
      if (agent === handle.agent) job.resolve({ status: 'completed' })
      return next()
    }))
    t.after(f.ctx.jobs.events.subscribe({ owners: 'all' }, (event: any) => {
      if (event.type === 'settled' && event.job.id === id) queueMicrotask(() => checkpoints.push('job wake'))
    }))
    t.after(f.ctx.on('session/event', (session: any, event: any) => {
      if (session !== handle.agent.session) return
      if (event.type === 'turn/end') checkpoints.push('refusal')
      if (event.type === 'goal/change' && event.data.operation === 'block') checkpoints.push('blocked')
    }))
  }
  const goal = f.ctx.goals.create(handle.agent, { objective: 'synthetic test goal', maxGoalRounds: 3 })
  if (name === 'pi refusal') assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
  release.resolve()
  await handle.agent.whenIdle()
  const after = f.ctx.goals.get(handle.agent)
  if (name === 'pi refusal') assert.deepEqual(checkpoints, ['refusal', 'job wake', 'blocked'])
  assert.equal(after.phase, expected)
  assert.equal(after.revision, goal.revision + (expected === 'blocked' ? 1 : 0))
  if (expected === 'blocked') {
    assert.deepEqual(after.blockedReason, { code: 'cyber-policy-refusal', message: 'Goal stopped after a cyber-policy content refusal.' })
    handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'repeat synthetic request' }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    assert.equal(handle.state.requests.length, 2)
    assert.equal(f.ctx.goals.get(handle.agent).revision, after.revision, 'repeated refusal cannot mutate a blocked goal')
  }
})

test('terminal refusal during host verification is unavailable and cannot be replayed', { timeout: 15000 }, async t => {
  const runtime = await createRuntime({ product: false, retry: false, subagents: true })
  t.after(() => runtime.dispose())
  const { ctx } = runtime
  await ctx.plugin((await load<any>('dsh-goal')).default).await()
  const { agent, state } = await runtime.createAgent({ sessionId: 'early-cyber', adapter: { failure: { code: 'PI_AI_ERROR', message: 'cyber_policy: private' }, failures: 1 } })
  const ref = ctx.goals.create(agent, { objective: 'A goal during feature startup', maxGoalRounds: 2 })
  let earlyEvent: any
  let earlyStatus: unknown
  const capture = ctx.on('session/event', (session: any, event: any) => {
    if (session === agent.session && event.type === 'turn/end') earlyEvent ??= event
  })
  t.after(capture)
  const plugin = { ...goalWait, apply(scope: any, config: any) {
    goalWait.apply(scope, config)
    scope.on('internal/status', (fiber: any) => {
      if (fiber.ctx.fiber !== scope.fiber || fiber.state !== 2 || earlyEvent) return
      earlyStatus = goalWait.runtimeStatus(scope).capabilities.cyberPolicyStop
      agent.session.append('turn/end', { turn: 0, reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: 'cyber_policy: private' } } })
    })
  } }
  const mounted = ctx.plugin(plugin, { strategy: 'native', stopOnCyberPolicy: true })
  await mounted.await()
  assert.ok(earlyEvent, 'the native Session published before host verification')
  assert.deepEqual(earlyStatus, { phase: 'unavailable', reason: 'Verified native host required.' })
  await until(() => goalWait.runtimeStatus(mounted.ctx).capabilities.cyberPolicyStop.phase, value => value === 'active', 'verified stop')
  ctx.emit('session/event', agent.session, structuredClone(earlyEvent))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(ctx.goals.get(agent).revision, ref.revision, 'mount and replay do not block retroactively')
  agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'new synthetic request' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  assert.equal(state.requests.length, 1)
  assert.equal(ctx.goals.get(agent).phase, 'blocked')
})

test('redelivery across remount and explicit resume cannot stop the newer revision', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'off', stopOnCyberPolicy: true } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'verified off strategy')
  const { agent, state } = await f.createAgent({ sessionId: 'cyber-replay', adapter: { failure: { code: 'PI_AI_ERROR', message: 'cyber_policy: private' }, failures: 2 } })
  f.ctx.goals.create(agent, { objective: 'Verify once per terminal event', maxGoalRounds: 2 })
  let terminal: any
  t.after(f.ctx.on('session/event', (session: any, event: any) => {
    if (session === agent.session && event.type === 'turn/end') terminal = event
  }))
  agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic replay request' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  assert.ok(terminal)
  const blocked = f.ctx.goals.get(agent)
  assert.equal(blocked.phase, 'blocked')
  await f.entry.update({ disabled: true }); await f.loader.await()
  await f.entry.update({ disabled: false }); await f.loader.await()
  assert.notEqual(f.entry.fiber, f.fiber)
  await until(() => goalWait.runtimeStatus(f.entry.fiber!.ctx), state => state.capabilities.continuation.phase === 'active', 'verified remount')
  f.ctx.goals.resume(agent, { id: blocked.id, revision: blocked.revision })
  f.ctx.emit('session/event', agent.session, structuredClone(terminal))
  await new Promise<void>(resolve => setImmediate(resolve))
  const current = f.ctx.goals.get(agent)
  assert.equal(current.phase, 'active')
  assert.equal(current.revision, blocked.revision + 1)
  assert.equal(state.requests.length, 1)
  agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'fresh synthetic request' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  assert.equal(state.requests.length, 2)
  assert.equal(f.ctx.goals.get(agent).phase, 'blocked', 'a new live failure still blocks after remount')
})
