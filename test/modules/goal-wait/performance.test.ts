import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createDescendantBuckets, detachDescendant, indexDescendant } from '../../../src/modules/goal-wait/descendants.ts'
import { createBackgroundPolicy } from '../../../src/modules/goal-wait/driver/background-work.ts'
import { createHarness } from './harness.ts'

test('exact retirement removes only the last sibling bucket; an unseen removal requires a reseed', () => {
  const buckets = createDescendantBuckets()
  const accepts = () => true
  const child = (id: string, parentSession: string) => ({ session: { id, header: { parentSession } } } as unknown as Agent)
  const first = child('a', 'root'), second = child('b', 'root')
  indexDescendant(buckets, first, accepts)
  indexDescendant(buckets, second, accepts)
  assert.equal(detachDescendant(buckets, first, accepts), true)
  assert.deepEqual([...buckets.children.get('root')!], [second])
  assert.equal(detachDescendant(buckets, second, accepts), true)
  for (let i = 0; i < 10_000; i++) {
    const agent = child(`child-${i}`, `root-${i}`)
    indexDescendant(buckets, agent, accepts)
    assert.equal(detachDescendant(buckets, agent, accepts), true)
  }
  assert.equal(buckets.children.size, 0)
  assert.equal(buckets.live.size, 0)
  indexDescendant(buckets, child('grandchild', 'a'), accepts)
  assert.equal(detachDescendant(buckets, first, accepts), false)
})

test('a goal-free checkpoint skips both registries and forgets a previous hold', async () => {
  const h = await createHarness()
  try {
    const parent = h.agent('no-goal')
    const agents = h.agents.list.bind(h.agents), jobs = h.jobs!.list.bind(h.jobs!)
    let scans = 0
    h.agents.list = () => { scans++; return agents() }
    h.jobs!.list = owner => { scans++; return jobs(owner) }
    await h.turnStopping(parent)
    assert.equal(scans, 0)
    const job = h.job(parent)
    const goal = h.createGoal(parent)
    assert.equal(goal.activation, 'disarmed')
    h.goals.set(parent.session.id, undefined)
    scans = 0
    await h.turnStopping(parent)
    assert.equal(scans, 0)
    h.settle(job)
    h.goals.set(parent.session.id, goal)
    await h.turnStopping(parent)
    assert.equal(h.goals.byKind('resume').length, 0)
  } finally { await h.dispose() }
})

test('a warm gate stops at the first resident child and releases quietly after the last sibling', async () => {
  const h = await createHarness({ config: { waitForJobs: false } })
  try {
    const parent = h.agent('wide')
    const first = h.agent('first', { parent: parent.session.id })
    const second = h.agent('second', { parent: parent.session.id })
    const deep = h.agent('deep', { parent: first.session.id })
    const goal = h.createGoal(parent)
    let reads = 0
    for (const child of [second, deep]) {
      const id = child.session.id
      Object.defineProperty(child.session, 'id', { get() { reads++; return id } })
    }
    await h.turnStopping(parent)
    assert.equal(reads, 0)
    assert.equal(goal.activation, 'disarmed')
    h.agents.drop(deep.id)
    h.agents.drop(first.id)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(goal.activation, 'disarmed')
    h.agents.drop(second.id)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(goal.activation, 'armed')
  } finally { await h.dispose() }
})

test('replacement reuses zero Job seeds only for the live owner lifetime', async () => {
  const h = await createHarness()
  try {
    let publish!: (event: { type: string; job: { owner: string; kind: string } }) => void
    Object.assign(h.jobs!, { events: { subscribe(_: unknown, listener: typeof publish) { publish = listener; return () => {} } } })
    const jobs = h.jobs!.list.bind(h.jobs!)
    let scans = 0
    h.jobs!.list = owner => { scans++; return jobs(owner) }
    const policy = createBackgroundPolicy(h.ctx)
    const stop = policy.subscribe(() => {})
    try {
      const owner = h.agent('owner')
      assert.equal(policy.allows(owner as unknown as Agent), true)
      assert.equal(policy.allows(owner as unknown as Agent), true)
      assert.equal(scans, 1)
      const job = { owner: owner.id, kind: 'workflow' }
      publish({ type: 'registered', job })
      assert.equal(policy.allows(owner as unknown as Agent), false)
      publish({ type: 'settled', job })
      assert.equal(policy.allows(owner as unknown as Agent), false, 'wait for the settlement handoff')
      await Promise.resolve()
      assert.equal(policy.allows(owner as unknown as Agent), true)
      assert.equal(scans, 1, 'settlement must not force a rescan of retained jobs')
      h.agents.drop(owner.id)
      const next = h.agent(owner.id)
      h.job(next, { owner: next.id })
      assert.equal(policy.allows(next as unknown as Agent), false)
      assert.equal(scans, 2)
    } finally { stop() }
  } finally { await h.dispose() }
})
