/** Real native Loader/Agent/Goal/Jobs and offline adapter; no HTTP listener or live profile. */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as goalWait from '../../src/modules/goal-wait/index.ts'
import { llm, startChild, load } from '../modules/retry/runtime.ts'
import { createGoalRuntime } from '../modules/goal-wait/native-runtime.ts'
import { until } from './loader-harness.ts'

test('owned activation-to-replacement switch preserves only held goal authority through exact native resume', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t)
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'activation owner')
  const handle = await f.createAgent({ sessionId: 'owned-switch-held' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  const job = f.ctx.jobs.start({ attached: true, kind: 'workflow', label: 'held across switch', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'switch safely', maxGoalRounds: 1 })
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
  await f.update({ strategy: 'replacement' })
  await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.mounted === 'replacement-port', 'owned replacement switch')
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.id, before.id)
  assert.equal(after.revision, before.revision + 1, 'one public native resume creates its documented revision')
  assert.equal(after.phase, 'active')
  assert.equal(after.activation, 'armed')
  assert.equal(after.roundsStarted, 0)
  assert.equal(handle.state.requests.length, 0)
  f.ctx.jobs.detach(job, handle.agent.session.id)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(handle.state.requests.length, 0, 'detach must not release a live job')
  finish({ status: 'completed' })
  await until(() => handle.state.requests.length, count => count === 1, 'settlement releases the job exactly once')
})

test('replacement to off and native restore one original stock driver while preserving legitimate activation', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'replacement owner')
  const handle = await f.createAgent({ sessionId: 'replacement-off-native' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'off pending work', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'off and native switch', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  await f.update({ strategy: 'off' })
  await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.requested === 'off', 'off owner')
  assert.equal(f.status().details.goalWait.mounted, 'none')
  const off = f.ctx.goals.get(handle.agent)
  assert.equal(off.id, before.id)
  assert.equal(off.revision, before.revision + 1)
  assert.equal(off.activation, 'armed')
  assert.equal(off.phase, 'active')
  assert.equal(handle.state.requests.length, 0)
  assert.equal(f.stockEntry().fiber?.isDisposed, true)
  await f.update({ strategy: 'native' })
  await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.mounted === 'host-driver', 'stock restored')
  await until(() => handle.state.requests.length, count => count === 1, 'official native ignores owned Jobs')
  await handle.agent.whenIdle()
  assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 1)
  assert.equal(f.stockEntry().fiber?.state, 2)
  assert.ok(!f.commits.some(change => change.options?.id === 'goal-round-driver' && change.options.disabled === true))
})

test('concurrent same-value external disarm during actual stock teardown revokes switch restoration', { timeout: 15000 }, async t => {
  const oldStackLimit = Error.stackTraceLimit
  Error.stackTraceLimit = 50
  t.after(() => { Error.stackTraceLimit = oldStackLimit })
  const f = await createGoalRuntime(t, { config: { strategy: 'native' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'native owner')
  const handle = await f.createAgent({ sessionId: 'stock-external-revocation' })
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const off = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === handle.agent) { entered.resolve(); await release.promise }
    return next()
  })
  try {
    handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic human turn' }], source: { kind: 'user' } }))
    await entered.promise
    const goal = f.ctx.goals.create(handle.agent, { objective: 'honor external disarm', maxGoalRounds: 1 })
    const descriptor = Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm')
    let calls = 0
    const stop = f.ctx.on('goal/activation-changed', ({ sessionId }: any) => {
      if (sessionId === handle.agent.session.id && calls++ === 0) f.ctx.goals.disarm(handle.agent)
    })
    await f.update({ strategy: 'off' })
    await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.requested === 'off', 'off after external revocation')
    stop()
    const after = f.ctx.goals.get(handle.agent)
    assert.equal(after.activation, 'disarmed')
    assert.equal(after.id, goal.id)
    assert.equal(after.revision, goal.revision, 'external same-value call never manufactures resume revision')
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), descriptor, 'temporary observer is removed')
  } finally { release.resolve(); off(); await handle.agent.whenIdle() }
})

test('unloading replacement restores stock and eligible goal, with no leaked transition observer', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'replacement owner')
  const handle = await f.createAgent({ sessionId: 'unload-port-owner' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'unload held work', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'unload restores official', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  const descriptor = Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm')
  await f.fiber.dispose()
  assert.equal(f.stockEntry().fiber?.state, 2)
  assert.equal(f.stockEntry().fiber?.isDisposed, false)
  assert.equal(f.ctx.goals.get(handle.agent).id, before.id)
  await until(() => handle.state.requests.length, count => count === 1, 'restored official continuation')
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), descriptor)
})

for (const waitForSubagents of [true, false]) test(`native join waits for a progressing real child and permits parked input (waitForSubagents=${waitForSubagents})`, { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'replacement', waitForSubagents } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'replacement with native join')
  const parent = await f.createAgent({ sessionId: 'join-parent', route: 'join-parent-route' })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let childAgent: any
  const off = f.ctx.on('agent/pre-step', async ({ agent, messages }: any, next: () => Promise<any>) => {
    if (agent.id !== 'join-parked-child') return next()
    childAgent = agent; entered.resolve(); await release.promise
    for (const message of messages.toReversed()) agent.inbox.prepend('next-turn', message)
    return { kind: 'reject' }
  })
  let child: Awaited<ReturnType<typeof startChild>> | undefined
  try {
    f.runtime.registerMock('join-child-route', { failures: 0 })
    child = await startChild(f.ctx, { provider: 'spawn', label: 'native join parked child', childId: 'join-parked-child',
      signal: new AbortController().signal, request: { parent: parent.agent, prompt: [{ type: 'text', text: 'synthetic child' }], agentOptions: { provider: 'join-child-route', model: 'integration-model' } } })
    await entered.promise
    const goal = f.ctx.goals.create(parent.agent, { objective: 'native join parked child', maxGoalRounds: 1 })
    await f.ctx.sessions.flush(parent.agent.session)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(f.ctx.goals.get(parent.agent).activation, 'armed')
    assert.equal(f.ctx.goals.get(parent.agent).revision, goal.revision)
    assert.equal(f.ctx.goals.get(parent.agent).roundsStarted, 0)
    assert.equal(parent.state.requests.length, 0)
    release.resolve()
    await until(() => parent.state.requests.length, count => count === 1, 'native join permits parked child')
    assert.equal(childAgent.status, 'idle')
    assert.ok(childAgent.inbox.nextTurn.length > 0, 'actual resident child has parked pending work')
    assert.equal(f.ctx.agents.get(childAgent.id), childAgent)
    assert.equal(f.ctx.goals.get(parent.agent).roundsStarted, 1)
  } finally { release.resolve(); off(); await child?.dispose() }
})

test('native join tracks an external provider with no local Agent through owned cleanup before continuation', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'external provider host')
  const parent = await f.createAgent({ sessionId: 'external-provider-parent' })
  const result = Promise.withResolvers<any>(), cleanup = Promise.withResolvers<void>(), disposing = Promise.withResolvers<void>()
  const unregister = f.ctx.subagents.registerProvider({ name: 'offline-external', capabilities: {}, inheritsParentContext: false,
    async start() { return { id: 'offline-external-child', result: result.promise, async dispose() { disposing.resolve(); await cleanup.promise } } } })
  let activation: any
  try {
    activation = await f.ctx.subagents.startActivation({ provider: 'offline-external', signal: new AbortController().signal, delivery: 'caller',
      parent: parent.agent, prompt: [{ type: 'text', text: 'offline external work' }] })
    assert.equal(f.ctx.agents.get(activation.childId), undefined)
    f.ctx.goals.create(parent.agent, { objective: 'external provider cleanup', maxGoalRounds: 1 })
    await f.ctx.sessions.flush(parent.agent.session)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(f.ctx.goals.get(parent.agent).activation, 'armed')
    assert.equal(parent.state.requests.length, 0)
    result.resolve({ stopReason: 'completed', output: [] })
    await disposing.promise
    assert.equal(parent.state.requests.length, 0, 'terminal result alone is not resource release')
    cleanup.resolve()
    await activation.result
    await until(() => parent.state.requests.length, count => count === 1, 'external provider cleanup complete')
    assert.equal(f.ctx.goals.get(parent.agent).roundsStarted, 1)
  } finally { result.resolve({ stopReason: 'aborted', output: [] }); cleanup.resolve(); await activation?.dispose(); unregister() }
})

test('live replacement policy wakes existing eligible goals without remounting its driver', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'replacement live policy')
  const handle = await f.createAgent({ sessionId: 'replacement-live-policy' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'ignored after save', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  f.ctx.goals.create(handle.agent, { objective: 'live wait policy', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(handle.state.requests.length, 0)
  const runtime = [...f.ctx.registry.values()].find((entry: any) => entry.name === 'goal-wait-owned-replacement-driver') as any
  const before = [...runtime.fibers][0]
  await f.update({ strategy: 'replacement', waitForJobs: false })
  await until(() => handle.state.requests.length, count => count === 1, 'saved policy wakes port')
  assert.equal([...runtime.fibers][0], before)
  assert.equal(before.isDisposed, false)
  assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 1)
})

test('a rejected duplicate activation module never disarms the current replacement owner goal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'original replacement owner')
  const handle = await f.createAgent({ sessionId: 'duplicate-owner-authority' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'owned wait', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'retain first owner', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  const peer = f.ctx.plugin({ name: 'duplicate-goal-distribution', inject: goalWait.inject, apply(scope: any) { goalWait.apply(scope, { strategy: 'activation' }) } })
  await peer.await()
  await until(() => goalWait.runtimeStatus(peer.ctx), state => !!state.details.goalWait.fallback, 'duplicate conflict')
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'armed')
  assert.equal(f.ctx.goals.get(handle.agent).revision, before.revision)
  assert.equal(f.status().details.goalWait.mounted, 'replacement-port')
  await peer.dispose()
})

test('busy replacement drain stays pending with no stock admission and honors external revocation', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'replacement active')
  const handle = await f.createAgent({ sessionId: 'busy-native-switch' })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const off = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === handle.agent) { entered.resolve(); await release.promise }
    return next()
  })
  try {
    f.ctx.goals.create(handle.agent, { objective: 'busy switch revocation', maxGoalRounds: 1 })
    await entered.promise
    await f.update({ strategy: 'native' })
    await until(f.status, state => state.details.goalWait.requested === 'native' && state.capabilities.continuation.phase === 'unavailable', 'busy drain pending')
    assert.equal(f.status().details.goalWait.mounted, 'none')
    assert.equal(f.stockEntry().fiber?.isDisposed, true)
    f.ctx.goals.disarm(handle.agent)
    release.resolve()
    await handle.agent.whenIdle()
    await until(f.status, state => state.details.goalWait.mounted === 'host-driver', 'native after drain')
    assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
    assert.equal(f.ctx.goals.get(handle.agent).phase, 'active')
    assert.equal(handle.state.requests.length, 0)
  } finally { release.resolve(); off() }
})

test('terminal and pre-existing external disarm goals never acquire authority during strategy switches or unload', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'phase fence port')
  const cases: any[] = []
  for (const phase of ['active', 'paused', 'blocked', 'complete']) {
    const handle = await f.createAgent({ sessionId: 'phase-fence-' + phase, route: 'phase-route-' + phase })
    const goal = f.ctx.goals.create(handle.agent, { objective: 'never rearm ' + phase, maxGoalRounds: 1 })
    if (phase === 'active') f.ctx.goals.disarm(handle.agent)
    else if (phase === 'blocked') f.ctx.goals.block(handle.agent, goal, { code: 'synthetic', message: 'Synthetic blocked' })
    else f.ctx.goals[phase === 'complete' ? 'complete' : 'pause'](handle.agent, goal)
    cases.push({ handle, before: f.ctx.goals.get(handle.agent) })
  }
  for (const strategy of ['off', 'activation', 'replacement']) {
    await f.update({ strategy })
    await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.requested === strategy, 'phase fence ' + strategy)
  }
  await f.fiber.dispose()
  for (const { handle, before } of cases) {
    const after = f.ctx.goals.get(handle.agent)
    assert.equal(after.id, before.id); assert.equal(after.revision, before.revision)
    assert.equal(after.phase, before.phase); assert.equal(after.activation, 'disarmed')
    assert.equal(handle.state.requests.length, 0)
  }
})

test('an unrecognizable truncated native lifecycle stack never grants restoration or reports active success', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'native' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'native before unknown stack')
  const handle = await f.createAgent({ sessionId: 'unknown-native-authority' })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const off = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === handle.agent) { entered.resolve(); await release.promise }
    return next()
  })
  const old = Error.stackTraceLimit
  try {
    handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic turn' }], source: { kind: 'user' } }))
    await entered.promise
    const goal = f.ctx.goals.create(handle.agent, { objective: 'unknown authority stays disarmed', maxGoalRounds: 1 })
    Error.stackTraceLimit = 1
    await f.update({ strategy: 'off' })
    await until(f.status, state => state.details.goalWait.requested === 'off' && !!state.details.goalWait.fallback, 'unknown authority diagnostic')
    assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
    assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
    assert.equal(f.ctx.goals.get(handle.agent).revision, goal.revision)
  } finally { Error.stackTraceLimit = old; release.resolve(); off(); await handle.agent.whenIdle() }
})

test('module runtimeStatus reports an actual dependency-pending replacement until its native fiber becomes active', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { jobs: false, config: { strategy: 'replacement' } })
  await until(f.status, state => !!state.details.goalWait.fallback, 'missing Jobs pending diagnostic')
  assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
  assert.equal(f.status().details.goalWait.mounted, 'none')
  assert.equal(f.stockEntry().fiber?.isDisposed, true)
  const handle = await f.createAgent({ sessionId: 'pending-created-goal' })
  const goal = f.ctx.goals.create(handle.agent, { objective: 'goal created during pending mount', maxGoalRounds: 1 })
  await f.ctx.sessions.flush(handle.agent.session)
  await f.ctx.plugin((await load<any>('dsh-jobs-local')).default, {}).await()
  const detach = f.ctx.jobs.attachController('late-jobs-test'); t.after(detach)
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'late native Jobs mounted')
  assert.equal(f.status().details.goalWait.mounted, 'replacement-port')
  await until(() => handle.state.requests.length, count => count === 1, 'pending-created goal retains legitimate authority')
  assert.equal(f.ctx.goals.get(handle.agent).id, goal.id)
})

test('a dependency-pending replacement can switch back to stock without stranding a newly authorized goal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { jobs: false, config: { strategy: 'replacement' } })
  await until(f.status, state => !!state.details.goalWait.fallback, 'pending before stock rollback')
  const handle = await f.createAgent({ sessionId: 'pending-rollback-goal' })
  const goal = f.ctx.goals.create(handle.agent, { objective: 'rollback pending owner', maxGoalRounds: 1 })
  await f.ctx.sessions.flush(handle.agent.session)
  await f.update({ strategy: 'native' })
  await until(f.status, state => state.capabilities.continuation.phase === 'active' && state.details.goalWait.mounted === 'host-driver', 'pending rollback restored stock')
  await until(() => handle.state.requests.length, count => count === 1, 'pending rollback goal continues')
  assert.equal(f.ctx.goals.get(handle.agent).id, goal.id)
  assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 1)
})

test('native teardown treats same-wrapper descriptor flag replacement as external revocation and preserves it', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'native' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'stock before descriptor revocation')
  const handle = await f.createAgent({ sessionId: 'stock-descriptor-revocation' })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const offStep = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === handle.agent) { entered.resolve(); await release.promise }
    return next()
  })
  let foreign: PropertyDescriptor | undefined
  let offActivation: (() => void) | undefined
  try {
    handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic human turn' }], source: { kind: 'user' } }))
    await entered.promise
    const before = f.ctx.goals.create(handle.agent, { objective: 'respect descriptor owner', maxGoalRounds: 1 })
    offActivation = f.ctx.on('goal/activation-changed', ({ sessionId }: any) => {
      if (sessionId !== handle.agent.session.id || foreign) return
      const installed = Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm')!
      foreign = { ...installed, enumerable: !installed.enumerable }
      Object.defineProperty(f.ctx.goals, 'disarm', foreign)
    })
    await f.update({ strategy: 'off' })
    await until(f.status, state => state.details.goalWait.requested === 'off' && (state.capabilities.continuation.phase === 'active' || !!state.details.goalWait.fallback), 'descriptor handover settled')
    const after = f.ctx.goals.get(handle.agent)
    assert.equal(after.activation, 'disarmed', 'descriptor replacement cannot manufacture resume authority')
    assert.equal(after.revision, before.revision)
    assert.equal(after.phase, 'active')
    assert.ok(foreign)
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign, 'foreign flags are never overwritten')
    assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
    assert.match(f.status().details.goalWait.fallback!, /descriptor/)
    offActivation?.(); offActivation = undefined
    const resumed = f.ctx.goals.resume(handle.agent, after)
    const delegated = f.ctx.goals.disarm(handle.agent)
    assert.equal(delegated.revision, resumed.revision, 'an externally retained closed wrapper delegates the native method')
    assert.equal(delegated.activation, 'disarmed')
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign)
  } finally { offActivation?.(); release.resolve(); offStep(); await handle.agent.whenIdle() }
})

test('pending replacement preserves a foreign same-wrapper descriptor and never resumes after late Jobs mount', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { jobs: false, config: { strategy: 'replacement' } })
  await until(f.status, state => !!state.details.goalWait.fallback, 'pending port before descriptor revocation')
  const installed = Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm')!
  const foreign = { ...installed, enumerable: !installed.enumerable }
  Object.defineProperty(f.ctx.goals, 'disarm', foreign)
  const handle = await f.createAgent({ sessionId: 'pending-descriptor-revocation' })
  const before = f.ctx.goals.create(handle.agent, { objective: 'pending descriptor owner', maxGoalRounds: 1 })
  await f.ctx.plugin((await load<any>('dsh-jobs-local')).default, {}).await()
  const detach = f.ctx.jobs.attachController('pending-descriptor-test'); t.after(detach)
  await until(f.status, state => !!state.details.goalWait.fallback?.includes('descriptor'), 'pending descriptor revocation diagnostic')
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.id, before.id); assert.equal(after.revision, before.revision)
  assert.equal(after.activation, 'disarmed'); assert.equal(after.phase, 'active')
  assert.equal(handle.state.requests.length, 0)
  assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign)
  assert.equal(f.ctx.goals.disarm(handle.agent).revision, before.revision, 'retained closed wrapper delegates without changing authority')
})

for (const strategy of ['off', 'native'] as const) test('activation to ' + strategy + ' never bypasses observed same-value disarm through legacy gate disposal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t)
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'activation before observed revocation')
  const handle = await f.createAgent({ sessionId: 'gate-dispose-revocation-' + strategy })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'gate-owned wait', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'no second resume authority', maxGoalRounds: 1 })
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
  let revoked = false
  if (strategy === 'off') f.stockEntry().fiber!.ctx.effect(() => () => { revoked = true; f.ctx.goals.disarm(handle.agent) })
  else {
    const stop = f.ctx.on('goal/changed', ({ agent, change }: any) => {
      if (agent !== handle.agent || revoked || change.operation !== 'resume') return
      revoked = true; f.ctx.goals.disarm(handle.agent)
    }, { prepend: true })
    t.after(stop)
  }
  await f.update({ strategy })
  await until(f.status, state => state.details.goalWait.requested === strategy && (state.capabilities.continuation.phase === 'active' || !!state.details.goalWait.fallback), 'observed revocation switch settled')
  assert.equal(revoked, true, 'actual native lifecycle emitted an observable external disarm')
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.activation, 'disarmed')
  assert.equal(after.revision, before.revision + (strategy === 'native' ? 1 : 0), 'no legacy gate.dispose resume after observable revocation')
  assert.equal(after.phase, 'active')
  assert.equal(handle.state.requests.length, 0)
})

test('a nonconfigurable foreign disarm descriptor cannot prevent replacement unload from draining and restoring stock', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'port before nonconfigurable observer')
  const handle = await f.createAgent({ sessionId: 'nonconfigurable-unload' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'pending through foreign descriptor', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'cleanup must not depend on observation', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  const foreign = { configurable: false, enumerable: true, writable: true, value: f.ctx.goals.disarm }
  Object.defineProperty(f.ctx.goals, 'disarm', foreign)
  await f.fiber.dispose()
  assert.equal(f.stockEntry().fiber?.state, 2, 'stock restoration runs even when a temporary observer cannot be installed')
  assert.equal(f.stockEntry().fiber?.isDisposed, false)
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.id, before.id); assert.equal(after.revision, before.revision)
  assert.equal(after.activation, 'disarmed'); assert.equal(after.phase, 'active')
  assert.equal(handle.state.requests.length, 0, 'unobserved cleanup never guesses resume authority')
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign)
})

for (const field of ['enumerable', 'configurable', 'writable'] as const) test('activation gate cannot resume after foreign descriptor ' + field + ' replacement', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t)
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'gate before descriptor flag change')
  const handle = await f.createAgent({ sessionId: 'gate-descriptor-' + field })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'held descriptor goal', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'preserve foreign ' + field, maxGoalRounds: 1 })
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
  let foreign: PropertyDescriptor | undefined
  f.stockEntry().fiber!.ctx.effect(() => () => {
    const installed = Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm')!
    foreign = { ...installed, [field]: !installed[field] }
    Object.defineProperty(f.ctx.goals, 'disarm', foreign)
  })
  await f.update({ strategy: 'off' })
  await until(f.status, state => !!state.details.goalWait.fallback?.includes('descriptor'), 'descriptor flag revocation settled')
  assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.activation, 'disarmed'); assert.equal(after.revision, before.revision)
  assert.equal(after.phase, 'active'); assert.equal(handle.state.requests.length, 0)
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign)
})

test('observer installation failure reports unavailable during a native switch without preventing stock restoration', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'port before nonconfigurable native switch')
  const handle = await f.createAgent({ sessionId: 'nonconfigurable-native-switch' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'unobserved switch wait', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'no authority without an observer', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  const foreign = { configurable: false, enumerable: true, writable: true, value: f.ctx.goals.disarm }
  Object.defineProperty(f.ctx.goals, 'disarm', foreign)
  await f.update({ strategy: 'native' })
  await until(f.status, state => !!state.details.goalWait.fallback?.includes('observer unavailable'), 'observer installation diagnostic')
  await until(() => f.stockEntry().fiber?.state, state => state === 2, 'unobserved native switch restored stock')
  assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.activation, 'disarmed'); assert.equal(after.revision, before.revision)
  assert.equal(handle.state.requests.length, 0)
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals, 'disarm'), foreign)
})

test('authority observation remains effective for other goals during synchronous public resume callbacks', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'port before multi-goal restore')
  const handles: any[] = [], goals: any[] = []
  for (const name of ['first', 'second']) {
    const handle = await f.createAgent({ sessionId: 'multi-restore-' + name, route: 'multi-restore-route-' + name })
    let finish!: (value: { status: string }) => void
    const done = new Promise<{ status: string }>(resolve => { finish = resolve })
    f.ctx.jobs.start({ kind: 'workflow', label: 'multi-goal native wait', owner: handle.agent.session.id,
      run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
    handles.push(handle); goals.push(f.ctx.goals.create(handle.agent, { objective: 'multi-goal ' + name, maxGoalRounds: 1 }))
  }
  await new Promise<void>(resolve => setImmediate(resolve))
  let revoked = false
  const stop = f.ctx.on('goal/changed', ({ agent, change }: any) => {
    if (agent !== handles[0].agent || change.operation !== 'resume' || revoked) return
    revoked = true; f.ctx.goals.disarm(handles[1].agent)
  }, { prepend: true })
  t.after(stop)
  await f.update({ strategy: 'off' })
  await until(f.status, state => state.details.goalWait.requested === 'off' && state.capabilities.continuation.phase === 'active', 'multi-goal restoration settled')
  assert.equal(revoked, true)
  assert.equal(f.ctx.goals.get(handles[0].agent).revision, goals[0].revision + 1)
  assert.equal(f.ctx.goals.get(handles[1].agent).revision, goals[1].revision)
  assert.equal(f.ctx.goals.get(handles[1].agent).activation, 'disarmed')
  assert.equal(handles[0].state.requests.length + handles[1].state.requests.length, 0)
})

test('a failed owned switch cannot recover gate authority after an observed disarm and explicit stock disable', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t)
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'activation before failed switch')
  const handle = await f.createAgent({ sessionId: 'failed-restore-revocation' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  f.ctx.jobs.start({ kind: 'workflow', label: 'failed switch hold', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const before = f.ctx.goals.create(handle.agent, { objective: 'failed switch has no fallback authority', maxGoalRounds: 1 })
  const stock = f.stockEntry()
  let revoked = false
  stock.fiber!.ctx.effect(() => async () => {
    revoked = true; f.ctx.goals.disarm(handle.agent)
    await stock.update({ disabled: true })
  })
  await f.update({ strategy: 'replacement' })
  await until(f.status, state => !!state.details.goalWait.fallback, 'stock-disabled switch diagnostic')
  assert.equal(revoked, true)
  assert.equal(f.status().capabilities.continuation.phase, 'unavailable')
  assert.equal(stock.disabled, true)
  const after = f.ctx.goals.get(handle.agent)
  assert.equal(after.activation, 'disarmed'); assert.equal(after.revision, before.revision)
  assert.equal(after.phase, 'active'); assert.equal(handle.state.requests.length, 0)
  await f.fiber.dispose()
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'disarmed')
  assert.equal(stock.disabled, true, 'cleanup does not undo the external native disable')
})

test('ordinary module replacement uses the pinned port, retains armed authority while Jobs wait, and wakes quietly', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement' } })
  const { ctx, runtime } = f
  const state = await until(() => goalWait.runtimeStatus(f.fiber.ctx), value => value.capabilities.continuation.phase !== 'unavailable' || !!value.details.goalWait.fallback, 'replacement mount')
  assert.equal(state.details.goalWait.mounted, 'replacement-port', JSON.stringify(state))
  assert.deepEqual(state.details.goalWait.host, {
    distribution: '0.4.1-alpha.2', cordis: '4.3.1-alpha.3',
    driverSha256: 'c082abf80611dada42063dc9424f6b0c8a68133a1072cd87a6e00f57ccf10884',
  })
  const handle = await runtime.createAgent({ sessionId: 'parity-goal-port' })
  let finish!: (value: { status: string }) => void
  const done = new Promise<{ status: string }>(resolve => { finish = resolve })
  const id = ctx.jobs.start({ kind: 'workflow', label: 'quiet native work', owner: handle.agent.session.id,
    run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
  const created = ctx.goals.create(handle.agent, { objective: 'Exercise pinned continuation', maxGoalRounds: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(ctx.goals.get(handle.agent).activation, 'armed')
  assert.equal(ctx.goals.get(handle.agent).revision, created.revision)
  assert.equal(ctx.goals.get(handle.agent).roundsStarted, 0)
  assert.equal(handle.state.requests.length, 0)
  finish({ status: 'completed' })
  await ctx.jobs.wait(id, 1000, handle.agent.session.id)
  await until(() => handle.state.requests.length, count => count === 1, 'quiet Job port wake')
  await handle.agent.whenIdle()
  assert.equal(ctx.goals.get(handle.agent).roundsStarted, 1)
  assert.equal(handle.state.requests.length, 1)
})

for (const driver of ['native', 'replacement']) test(`a cold Session with no messages opens its durable Goal disarmed under ${driver}`, { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { persistent: true, config: { strategy: 'replacement' } })
  await until(f.status, state => state.details.goalWait.mounted === 'replacement-port', 'initial replacement owner')
  const sessionId = 'cold-empty-goal', route = 'cold-empty-goal-route'
  const first = await f.createAgent({ sessionId, route, seed: [], adapter: { failures: 0 } })
  const done = Promise.withResolvers<{ status: string }>()
  f.ctx.jobs.start({ kind: 'workflow', label: 'held until cold open', owner: sessionId,
    run: () => ({ done: done.promise, cancel: () => done.resolve({ status: 'killed' }) }) })
  const goal = f.ctx.goals.create(first.agent, { objective: 'continue an empty Session only when authorized', maxGoalRounds: 1 })
  assert.equal(f.ctx.goals.get(first.agent).activation, 'armed')
  assert.ok(await f.ctx.sessions.flush(first.agent.session))
  await first.dispose()
  const reopened = await f.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: { provider: route, model: 'integration-model' } })
  try {
    assert.notEqual(reopened.agent, first.agent)
    assert.deepEqual(reopened.agent.session.snapshotEvents().filter((event: any) => event.type === 'user/message'), [])
    assert.equal(f.ctx.goals.get(reopened.agent).activation, 'disarmed')
    done.resolve({ status: 'completed' })
    assert.deepEqual(f.ctx.jobs.list(sessionId), [], 'native disposal retires Jobs of the old Agent')
    await f.update({ strategy: 'native' })
    await until(f.status, state => state.details.goalWait.mounted === 'host-driver', 'stock after cold open')
    if (driver === 'replacement') {
      await f.update({ strategy: 'replacement' })
      await until(f.status, state => state.details.goalWait.mounted === 'replacement-port', 'replacement after cold open')
    }
    const cold = f.ctx.goals.get(reopened.agent)
    assert.equal(cold.id, goal.id)
    assert.equal(cold.revision, goal.revision)
    assert.equal(cold.phase, 'active')
    assert.equal(cold.activation, 'disarmed')
    assert.equal(cold.roundsStarted, 0)
    assert.equal(first.state.requests.length, 0)
    // In this persisted empty-Session composition, stock rejects the manual
    // continuation at pre-step (one blocked Turn, no provider dispatch). The
    // replacement must preserve that fence rather than force a round through.
    f.ctx.goals.resume(reopened.agent, { id: cold.id, revision: cold.revision })
    const after = await until(() => f.ctx.goals.get(reopened.agent), value => value.phase === 'paused', 'cold Goal pre-step settlement')
    assert.equal(after.activation, 'disarmed')
    assert.equal(after.roundsStarted, 0)
    assert.equal(first.state.requests.length, 0)
    assert.deepEqual(reopened.agent.session.snapshotEvents().filter((event: any) => event.type === 'turn/end')
      .map((event: any) => event.data.reason.kind), ['blocked'])
  } finally { done.resolve({ status: 'killed' }); await reopened.dispose() }
})

test('a first-step subagent fork inherits the open turn but holds only its live parent goal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'activation', waitForJobs: false } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'activation owner')
  const root = await f.createAgent({ sessionId: 'first-step-root', adapter: { failures: 0 } })
  const childId = 'first-step-fork'
  const rootStepping = Promise.withResolvers<void>(), releaseRoot = Promise.withResolvers<void>()
  const childStepping = Promise.withResolvers<any>(), releaseChild = Promise.withResolvers<void>()
  const off = f.ctx.on('agent/request-finish', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent === root.agent) { rootStepping.resolve(); await releaseRoot.promise }
    if (agent.id === childId) { childStepping.resolve(agent); await releaseChild.promise }
    return next()
  })
  let fork: Awaited<ReturnType<typeof startChild>> | undefined
  try {
    root.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'parent turn' }], source: { kind: 'user' } }))
    await rootStepping.promise
    const cut = root.agent.session.snapshotEvents().find((event: any) => event.type === 'step/start').seq
    f.runtime.registerMock('first-step-fork-route', { failures: 0 })
    fork = await startChild(f.ctx, { provider: 'fork', childId, label: 'first-step fork', signal: new AbortController().signal,
      request: { parent: root.agent, prompt: [{ type: 'text', text: 'child work' }], agentOptions: { provider: 'first-step-fork-route', model: 'integration-model' } } })
    const child = await childStepping.promise
    assert.equal(child.session.inheritedEventCount, cut)
    const inherited = child.session.snapshotEvents().slice(0, cut)
    assert.ok(inherited.some((event: any) => event.type === 'turn/start' && !child.session.isOwnSeq(event.seq)))
    assert.equal(f.ctx.subagents.rootOf(child), root.agent)
    const goal = f.ctx.goals.create(root.agent, { objective: 'wait for the fork', maxGoalRounds: 1 })
    releaseRoot.resolve()
    await root.agent.whenIdle()
    assert.deepEqual(f.ctx.goals.get(root.agent), { ...goal, activation: 'disarmed' })
    assert.equal(root.state.requests.length, 1)
    releaseChild.resolve()
    await fork.result
    await until(() => root.state.requests.length, count => count === 2, 'one goal round after fork disposal')
    await root.agent.whenIdle()
    assert.equal(f.ctx.goals.get(root.agent).roundsStarted, 1)
  } finally { releaseRoot.resolve(); releaseChild.resolve(); off(); await fork?.dispose() }
})

for (const strategy of ['native', 'replacement']) test(`0.4.1-alpha.2 `+strategy+' joins the whole root tree but does not block a member goal on its grandchild', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', strategy+' tree owner')
  const root = await f.createAgent({ sessionId: 'tree-root-'+strategy, route: 'tree-root-route-'+strategy })
  const memberEntered = Promise.withResolvers<any>(), releaseMember = Promise.withResolvers<void>()
  const leafEntered = Promise.withResolvers<any>(), releaseLeaf = Promise.withResolvers<void>()
  const memberId = 'tree-member-'+strategy, leafId = 'tree-leaf-'+strategy
  const off = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => {
    if (agent.id === memberId && !f.ctx.goals.get(agent)) { memberEntered.resolve(agent); await releaseMember.promise }
    if (agent.id === leafId) { leafEntered.resolve(agent); await releaseLeaf.promise }
    return next()
  })
  const memberState = f.runtime.registerMock('tree-member-route-'+strategy, { failures: 0 })
  f.runtime.registerMock('tree-leaf-route-'+strategy, { failures: 0 })
  let member: Awaited<ReturnType<typeof startChild>> | undefined, leaf: Awaited<ReturnType<typeof startChild>> | undefined
  try {
    member = await startChild(f.ctx, { provider: 'spawn', childId: memberId, label: 'member with its own goal', signal: new AbortController().signal,
      request: { parent: root.agent, prompt: [{ type: 'text', text: 'initial member turn' }], agentOptions: { provider: 'tree-member-route-'+strategy, model: 'integration-model' } } })
    const memberAgent = await memberEntered.promise
    leaf = await startChild(f.ctx, { provider: 'spawn', childId: leafId, label: 'progressing grandchild', signal: new AbortController().signal,
      request: { parent: memberAgent, prompt: [{ type: 'text', text: 'leaf work' }], agentOptions: { provider: 'tree-leaf-route-'+strategy, model: 'integration-model' } } })
    const leafAgent = await leafEntered.promise
    assert.equal(f.ctx.subagents.rootOf(memberAgent), root.agent)
    assert.equal(f.ctx.subagents.rootOf(leafAgent), root.agent)
    const rootGoal = f.ctx.goals.create(root.agent, { objective: 'join entire progressing tree', maxGoalRounds: 1 })
    f.ctx.goals.create(memberAgent, { objective: 'member must not acquire an obsolete subtree barrier', maxGoalRounds: 1 })
    releaseMember.resolve()
    await until(() => memberState.requests.length, count => count === 2, 'member initial turn plus one goal round while leaf progresses')
    assert.equal(leafAgent.status, 'running')
    assert.equal(root.state.requests.length, 0, 'root still joins the progressing grandchild after member completion')
    assert.equal(f.ctx.goals.get(root.agent).roundsStarted, 0)
    assert.equal(f.ctx.goals.get(root.agent).revision, rootGoal.revision)
    assert.equal(f.ctx.goals.get(root.agent).activation, 'armed')
    releaseLeaf.resolve()
    await leaf.result
    await until(() => root.state.requests.length, count => count === 1, 'root proceeds once whole tree settles')
    await root.agent.whenIdle()
    assert.equal(f.ctx.goals.get(root.agent).roundsStarted, 1)
  } finally { releaseMember.resolve(); releaseLeaf.resolve(); off(); await leaf?.dispose(); await member?.dispose() }
})

test('replacement preserves subagent-kind Job waiting with generic Jobs disabled, including stopping', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'replacement', waitForJobs: false, waitForSubagents: true } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'filtered Job owner')
  const handle = await f.createAgent({ sessionId: 'filtered-job-owner' })
  const generic = Promise.withResolvers<{ status: string }>(), child = Promise.withResolvers<{ status: string }>()
  t.after(() => { generic.resolve({ status: 'killed' }); child.resolve({ status: 'killed' }) })
  f.ctx.jobs.start({ kind: 'workflow', label: 'ignored generic Job', owner: handle.agent.session.id, run: () => ({ done: generic.promise, cancel: () => generic.resolve({ status: 'killed' }) }) })
  const childId = f.ctx.jobs.start({ kind: 'subagent', label: 'counted subagent Job', owner: handle.agent.session.id, run: () => ({ done: child.promise, cancel() {} }) })
  const goal = f.ctx.goals.create(handle.agent, { objective: 'preserve subagent-kind Job filtering', maxGoalRounds: 1 })
  await f.ctx.sessions.flush(handle.agent.session)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(handle.state.requests.length, 0)
  f.ctx.jobs.kill(childId, handle.agent.session.id)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(f.ctx.jobs.list(handle.agent.session.id).find((job: any) => job.id === childId).status, 'stopping')
  assert.equal(handle.state.requests.length, 0, 'stopping remains live until actual settlement')
  assert.equal(f.ctx.goals.get(handle.agent).activation, 'armed')
  assert.equal(f.ctx.goals.get(handle.agent).revision, goal.revision)
  child.resolve({ status: 'killed' })
  await f.ctx.jobs.wait(childId, 1000, handle.agent.session.id)
  await until(() => handle.state.requests.length, count => count === 1, 'filtered Job quiet release')
  await handle.agent.whenIdle()
  assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 1)
  assert.ok(f.ctx.jobs.list(handle.agent.session.id).some((job: any) => job.kind === 'workflow' && job.status === 'running'), 'ignored generic Job is still progressing')
})
