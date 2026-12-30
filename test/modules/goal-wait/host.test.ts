/** Installed-host integration: real agents, goals, jobs and the unmodified native driver. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { goalWaitGate } from '../../../src/modules/goal-wait/index.ts'
import { createGoalRuntime } from './native-runtime.ts'
import { until } from '../../integration/loader-harness.ts'
import { createRuntime, load, runtimeVersion } from '../retry/runtime.ts'

for (const strategy of ['native', 'replacement', 'retiring'] as const) test(`${strategy} driver receives a new goal while loading`, { timeout: 10000 }, async t => {
  const f = await createGoalRuntime(t, { config: { strategy: 'off' } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'stock suppressed')
  const handle = await f.createAgent({ sessionId: `loading-${strategy}` })
  const name = strategy === 'native' ? 'goal-round-driver' : 'goal-wait-owned-replacement-driver'
  // Cordis resolves config just before synchronous apply. Its next microtask runs
  // after the real driver's listeners mount but before Cordis publishes ACTIVE.
  const observed = Promise.withResolvers<void>()
  const off = f.ctx.on('internal/config', (fiber: import('@deepseek-ai/cordis').Fiber, next: () => unknown) => {
    const config = next()
    if (fiber.runtime?.name === name) queueMicrotask(() => {
      try {
        assert.equal(fiber.isLive, true)
        assert.equal(fiber.isReady, false)
        if (strategy === 'retiring') {
          const signal = fiber.signal
          void fiber.dispose()
          assert.equal(fiber.isDisposed, true)
          assert.equal(fiber.isLive, true)
          assert.equal(signal.aborted, false)
        }
        f.ctx.goals.create(handle.agent, { objective: 'live before ready', maxGoalRounds: 1 })
        observed.resolve()
      } catch (error) { observed.reject(error) }
    })
    return config
  }, { global: true })
  t.after(off)
  await Promise.all([observed.promise, f.update({ strategy: strategy === 'native' ? 'native' : 'replacement' })])
  if (strategy === 'retiring') {
    await f.ctx.sessions.flush(handle.agent.session)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(handle.state.requests.length, 0)
    assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 0)
  } else {
    await until(() => handle.state.requests.length, count => count === 1, 'goal received during loading')
    await handle.agent.whenIdle()
    assert.equal(f.ctx.goals.get(handle.agent).roundsStarted, 1)
  }
})

test('a quiet native Job settlement wakes an activation hold without an artificial agent event', { timeout: 10000 }, async () => {
  const runtime = await createRuntime({ product: false, retry: false })
  const { ctx } = runtime
  let detach: (() => void) | undefined
  try {
    await ctx.plugin((await load<any>('dsh-goal')).default).await()
    await ctx.plugin((await load<any>('dsh-jobs-local')).default, {}).await()
    detach = ctx.jobs.attachController('quiet-job-gate-test')
    await ctx.plugin(goalWaitGate, {}).await()
    const handle = await runtime.createAgent({ sessionId: 'quiet-native-job' })
    let finish!: (value: { status: string }) => void
    const done = new Promise<{ status: string }>(resolve => { finish = resolve })
    const id = ctx.jobs.start({ kind: 'workflow', label: 'quiet owned job', owner: handle.agent.session.id, run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
    ctx.goals.create(handle.agent, { objective: 'quiet wake', maxGoalRounds: 1 })
    assert.equal(ctx.goals.get(handle.agent).activation, 'disarmed')
    finish({ status: 'completed' })
    await ctx.jobs.wait(id, 1000, handle.agent.session.id)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(ctx.goals.get(handle.agent).activation, 'armed')
    assert.equal(ctx.goals.get(handle.agent).phase, 'active')
  } finally { detach?.(); await runtime.dispose() }
})

test('conventional gate holds and releases beside the current official goal driver', { timeout: 10000 }, async (t) => {
  const runtime = await createRuntime({ product: false, retry: false })
  const { ctx } = runtime
  let detachController: (() => void) | undefined
  try {
    await ctx.plugin((await load<any>('dsh-goal')).default).await()
    await ctx.plugin((await load<any>('dsh-jobs-local')).default, {}).await()
    detachController = ctx.jobs.attachController('extras-host-gate-test')
    await ctx.plugin(goalWaitGate, {}).await()
    const native = await load<any>('dsh-goal-round-driver')
    const driver = ctx.plugin(native); await driver.await()
    const handle = await runtime.createAgent({ sessionId: 'extras-native-gate' })
    const { agent } = handle
    let finish!: (value: { status: string }) => void
    const done = new Promise<{ status: string }>(resolve => { finish = resolve })
    const id = ctx.jobs.start({ kind: 'workflow', label: 'offline held work', owner: agent.session.id,
      run: () => ({ done, cancel: () => finish({ status: 'killed' }) }) })
    const goal = ctx.goals.create(agent, { objective: 'Exercise the unmodified official driver', maxGoalRounds: 1 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const held = ctx.goals.get(agent)
    assert.equal(held.phase, 'active'); assert.equal(held.activation, 'disarmed')
    assert.equal(held.revision, goal.revision); assert.equal(held.roundsStarted, 0)
    assert.equal(handle.state.requests.length, 0)
    assert.ok([...ctx.registry.values()].some((entry: any) => entry.name === 'goal-round-driver'))
    finish({ status: 'completed' })
    await ctx.jobs.wait(id, 1000, agent.session.id)
    const ended = new Promise<void>(resolve => {
      const remove = ctx.on('session/event', (session: any, event: any) => {
        if (session.id === agent.session.id && event.type === 'turn/end') { remove(); resolve() }
      })
    })
    ctx.emit('agent/status', { agent, status: 'idle' })
    await ended
    assert.equal(ctx.goals.get(agent).roundsStarted, 1)
    assert.equal(handle.state.requests.length, 1)
    assert.equal(driver.isDisposed, false, 'the original native driver was not unloaded')
    t.diagnostic('real native goal driver and job registry: DSH ' + runtimeVersion)
  } finally { detachController?.(); await runtime.dispose() }
})
