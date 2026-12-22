import assert from "node:assert/strict"
import test from "node:test"
import { createResourceSampler } from "../../src/compute/resources.ts"

const MiB = 1024 ** 2
const plenty = { parallelism: 8, free: 16384 * MiB, available: 16384 * MiB }

test("effective CPU and memory limits reserve host capacity and can stop work", () => {
  const resources = { ...plenty, quota: 256 }
  const sample = createResourceSampler(() => resources)
  assert.deepEqual(sample(), { capacity: 6, byteLimit: 64 * MiB })
  resources.quota = 2.5
  assert.equal(sample().capacity, 1)
  resources.parallelism = 1
  assert.equal(sample().capacity, 0)
  resources.parallelism = resources.quota = 128
  assert.equal(sample().capacity, 96)
  resources.available = 512 * MiB
  const constrained = sample()
  assert.ok(constrained.capacity > 0 && constrained.capacity < 96)
  assert.ok(constrained.byteLimit > 0 && constrained.byteLimit < 64 * MiB)
  resources.free = 64 * MiB
  assert.deepEqual(sample(), { capacity: 0, byteLimit: 0 })
  resources.free = plenty.free
  resources.available = 0
  assert.equal(sample().capacity, 0)
})

test("sustained external pressure reduces capacity but the pool does not compete with itself", () => {
  const cpu = { count: 8, total: 800, idle: 800 }
  const sample = createResourceSampler(() => ({ ...plenty, cpu: { ...cpu } }))
  assert.equal(sample().capacity, 6)
  function tick(busy: number, running = 0) {
    cpu.total += 800
    cpu.idle += (8 - busy) * 100
    return sample(running).capacity
  }
  assert.equal(tick(6, 6), 6)
  assert.equal(tick(6, 6), 6)
  assert.equal(tick(8), 6, "ignore a transient spike")
  assert.equal(tick(8), 0)
  assert.equal(sample().capacity, 0, "unchanged counters are not evidence of recovery")
  tick(4)
  const partial = tick(4)
  assert.ok(partial > 0 && partial < 6)
  tick(0)
  assert.equal(tick(0), 6)
})

test("default system sampler returns a synchronous bounded budget", () => {
  const sample = createResourceSampler()
  const { capacity, byteLimit } = sample()
  assert.ok(Number.isSafeInteger(capacity) && capacity >= 0)
  assert.ok(Number.isSafeInteger(byteLimit) && byteLimit >= 0 && byteLimit <= 64 * MiB)
})

test("CPU topology changes discard pressure measured against the old core set", () => {
  const cpu = { count: 8, total: 800, idle: 0 }
  const sample = createResourceSampler(() => ({ ...plenty, cpu: { ...cpu } }))
  sample()
  cpu.total += 800
  sample()
  cpu.total += 800
  assert.equal(sample().capacity, 0)
  cpu.count = 16
  assert.equal(sample().capacity, 6)
})
