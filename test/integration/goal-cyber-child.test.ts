import test from 'node:test'
import assert from 'node:assert/strict'
import { createGoalRuntime } from '../modules/goal-wait/native-runtime.ts'
import { startChild } from '../modules/retry/runtime.ts'
import { until } from './loader-harness.ts'

test('a real child terminal cyber refusal never blocks its root goal', { timeout: 15000 }, async t => {
  const f = await createGoalRuntime(t, { subagents: true, config: { strategy: 'activation', stopOnCyberPolicy: true } })
  await until(f.status, state => state.capabilities.continuation.phase === 'active', 'verified owner')
  const root = await f.createAgent({ sessionId: 'cyber-child-root' })
  const work = Promise.withResolvers<{ status: string }>()
  t.after(() => work.resolve({ status: 'killed' }))
  f.ctx.jobs.start({ kind: 'workflow', label: 'hold root', owner: root.agent.id, run: () => ({ done: work.promise, cancel: () => work.resolve({ status: 'killed' }) }) })
  const goal = f.ctx.goals.create(root.agent, { objective: 'root remains active', maxGoalRounds: 2 })
  const state = f.runtime.registerMock('cyber-child-route', { failure: { code: 'PI_AI_ERROR', message: 'cyber_policy: child private' }, failures: 1 })
  const ended = Promise.withResolvers<any>()
  let childAgent: any, childGoal: any
  t.after(f.ctx.on('agent/pre-step', ({ agent }: any, next: () => Promise<any>) => {
    if (agent.id === 'cyber-real-child') {
      childAgent = agent
      childGoal = f.ctx.goals.create(agent, { objective: 'child goal remains active', maxGoalRounds: 2 })
    }
    return next()
  }))
  const off = f.ctx.on('session/event', (session: any, event: any) => {
    if (session.id === 'cyber-real-child' && event.type === 'turn/end' && event.data.reason.kind === 'error') {
      // Read after refusal processing, before one-shot subagent retirement.
      queueMicrotask(() => { try { ended.resolve(f.ctx.goals.get(childAgent)) } catch (error) { ended.reject(error) } })
    }
  })
  t.after(off)
  const child = await startChild(f.ctx, { provider: 'spawn', label: 'cyber child', childId: 'cyber-real-child', signal: new AbortController().signal, request: { parent: root.agent, prompt: [{ type: 'text', text: 'synthetic child' }], agentOptions: { provider: 'cyber-child-route', model: 'integration-model' } } })
  t.after(() => child.dispose())
  const afterChild = await ended.promise
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(state.requests.length, 1)
  const after = f.ctx.goals.get(root.agent)
  assert.equal(after.phase, 'active'); assert.equal(after.id, goal.id); assert.equal(after.revision, goal.revision)
  assert.equal(afterChild.phase, 'active'); assert.equal(afterChild.id, childGoal.id); assert.equal(afterChild.revision, childGoal.revision)
})
