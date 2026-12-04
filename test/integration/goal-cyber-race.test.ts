import test from 'node:test'
import assert from 'node:assert/strict'
import { createGoalRuntime } from '../modules/goal-wait/native-runtime.ts'
import { llm } from '../modules/retry/runtime.ts'
import { until } from './loader-harness.ts'

for (const action of ['pause', 'edit', 'disable', 'unload', 'unload-parent', 'unload-root'] as const) test('an earlier queued external ' + action + ' wins over a pending refusal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'activation', stopOnCyberPolicy: true } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'verified owner')
  const handle = await f.createAgent({ sessionId: 'cyber-external-pause', adapter: { failure: { code: 'PI_AI_ERROR', message: 'cyber_policy: private' }, failures: 1 } })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const pre = f.ctx.on('agent/pre-step', async ({ agent }: any, next: () => Promise<any>) => { if (agent === handle.agent) { entered.resolve(); await release.promise }; return next() })
  t.after(() => { release.resolve(); pre() })
  handle.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic request' }], source: { kind: 'user' } }))
  await entered.promise
  const goal = f.ctx.goals.create(handle.agent, { objective: 'preserve external pause', maxGoalRounds: 2 })
  const goals = f.ctx.goals
  const fibers = { parentIsRoot: f.fiber.parent.fiber === f.ctx.fiber, childUid: f.fiber.uid, parentUid: f.fiber.parent.fiber.uid, rootUid: f.ctx.fiber.uid }
  let blockedCalls = 0
  const block = goals.block
  goals.block = function (...args: any[]) { blockedCalls++; return block.apply(this, args) }
  t.after(() => { goals.block = block })
  let paused = false
  const off = f.ctx.on('session/event', (session: any, event: any) => {
    if (session !== handle.agent.session || event.type !== 'turn/end') return
    queueMicrotask(() => {
      const current = f.ctx.goals.get(handle.agent)
      if (current?.phase !== 'active') return
      paused = true
      if (action === 'pause') f.ctx.goals.pause(handle.agent, { id: current.id, revision: current.revision })
      if (action === 'edit') f.ctx.goals.edit(handle.agent, { id: current.id, revision: current.revision }, { objective: 'changed by user' })
      if (action === 'disable') void f.update({ strategy: 'activation', stopOnCyberPolicy: false })
      if (action === 'unload') void f.fiber.dispose()
      if (action === 'unload-parent') void f.fiber.parent.fiber.dispose()
      if (action === 'unload-root') void f.ctx.fiber.dispose()
    })
  }, { prepend: true })
  t.after(off)
  release.resolve(); await handle.agent.whenIdle(); await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(paused, true)
  if (action === 'unload-parent' || action === 'unload-root') { assert.equal(blockedCalls, 0, JSON.stringify(fibers)); return }
  const after = goals.get(handle.agent)
  assert.equal(after.phase, action === 'pause' ? 'paused' : 'active')
  assert.equal(after.revision, goal.revision + (action.startsWith('unload') || action === 'disable' ? 0 : 1))
})
