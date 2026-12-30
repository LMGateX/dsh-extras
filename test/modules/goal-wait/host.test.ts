/** Installed-host integration: real agents, goals, jobs and the unmodified native driver. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { goalWaitGate } from '../../../src/modules/goal-wait/index.ts'
import { assertHostVersion } from '../../../src/modules/goal-wait/driver/host-version.ts'
import { installNativeDriver } from '../../../src/modules/goal-wait/driver/native-driver.ts'
import { until } from '../../integration/loader-harness.ts'
import { createRuntime, load, runtimeVersion } from '../retry/runtime.ts'

for (const strategy of ['native', 'replacement']) test(`${strategy} drives a goal while the driver is live but still loading`, { timeout: 10000 }, async t => {
  const runtime = await createRuntime({ product: false, retry: false })
  t.after(() => runtime.dispose())
  const { ctx } = runtime
  await ctx.use((await load<any>('dsh-goal')).default).await()
  const native = await load<any>('dsh-goal-round-driver')
  const host = await assertHostVersion(ctx)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const driver = ctx.use({
    inject: native.inject,
    async apply(scope: typeof ctx) {
      if (strategy === 'native') native.apply(scope)
      else installNativeDriver(scope, undefined, host.driver)
      entered.resolve()
      await release.promise
    },
  })
  try {
    await Promise.race([entered.promise, driver.await()])
    assert.equal(driver.isLive, true)
    assert.equal(driver.isReady, false)
    const handle = await runtime.createAgent({ sessionId: `loading-${strategy}` })
    ctx.goals.create(handle.agent, { objective: 'live before ready', maxGoalRounds: 1 })
    await until(() => handle.state.requests.length, count => count === 1, 'round during loading')
    await handle.agent.whenIdle()
    assert.equal(ctx.goals.get(handle.agent).roundsStarted, 1)
    if (strategy === 'replacement') {
      const signal = driver.signal
      void driver.dispose()
      assert.equal(driver.isDisposed, true)
      assert.equal(driver.isLive, true, 'loading is still live until apply returns')
      assert.equal(signal.aborted, false)
      const late = await runtime.createAgent({ sessionId: 'disposed-while-loading', route: 'late-mock' })
      ctx.goals.create(late.agent, { objective: 'no late round', maxGoalRounds: 1 })
      await ctx.sessions.flush(late.agent.session)
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(late.state.requests.length, 0)
      assert.equal(ctx.goals.get(late.agent).roundsStarted, 0)
    }
  } finally { release.resolve(); await driver.await() }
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
