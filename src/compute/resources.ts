import { readFile } from "node:fs/promises"
import { availableParallelism, cpus, freemem } from "node:os"
import { posix } from "node:path"

const MiB = 1024 ** 2

interface CpuTimes {
  count: number
  total: number
  idle: number
}

interface Resources {
  cpu?: CpuTimes
  parallelism: number
  quota?: number
  free: number
  available: number
}

// Linux cgroup v2 may impose tighter limits at any ancestor. Missing or
// unreadable controls leave the portable availableParallelism limit in force.
async function cpuQuota() {
  const membership = await readFile("/proc/self/cgroup", "utf8")
  const path = membership.match(/^0::(\/.*)$/m)?.[1]
  if (!path) return Infinity
  let quota = Infinity
  for (let dir = posix.normalize(path); ; dir = posix.dirname(dir)) {
    const control = await readFile(`/sys/fs/cgroup${dir}/cpu.max`, "utf8").catch(() => "")
    const [limit, period] = control.trim().split(/\s+/).map(Number)
    if (limit > 0 && period > 0) quota = Math.min(quota, limit / period)
    if (dir === "/") return quota
  }
}

function systemResources() {
  let quota = Infinity
  let refreshAt = Infinity
  const refresh = async () => {
    refreshAt = Infinity
    try { quota = await cpuQuota() } catch { /* Keep the last known limit. */ }
    refreshAt = performance.now() + 2000
  }
  const ready = process.platform === "linux" ? refresh() : undefined
  const read = (): Resources => {
    if (performance.now() >= refreshAt) void refresh()
    const cores = cpus()
    let total = 0
    let idle = 0
    for (const { times } of cores) {
      total += times.user + times.nice + times.sys + times.idle + times.irq
      idle += times.idle
    }
    return {
      cpu: { count: cores.length, total, idle },
      parallelism: availableParallelism(), quota,
      free: freemem(), available: process.availableMemory(),
    }
  }
  return Object.assign(read, {ready})
}

export function createResourceSampler(read: (() => Resources) & {ready?: Promise<void>} = systemResources()) {
  let previous: CpuTimes | undefined
  const pressure = [0, 0, 0]
  const sample = (running = 0) => {
    const { cpu, parallelism, quota = Infinity, free, available } = read()
    if (!cpu || !previous || cpu.count !== previous.count || !cpu.count) {
      pressure.fill(0)
    } else {
      const elapsed = cpu.total - previous.total
      const idle = cpu.idle - previous.idle
      if (elapsed > 0 && idle >= 0 && idle <= elapsed) {
        // CPU counters cover all visible cores, not just the process quota.
        pressure.shift()
        pressure.push(Math.max(0, 1 - idle / elapsed - running / cpu.count))
      }
    }
    previous = cpu
    // Median rejects isolated spikes without smoothing hard limits.
    const external = [...pressure].sort((a, b) => a - b)[1]
    const cores = Math.floor(Math.min(parallelism, quota))
    // Leave a quarter of CPUs and at least 128 MiB for host activity.
    const headroom = Math.max(0, Math.min(free, available) - 128 * MiB)
    const byteLimit = Math.floor(Math.min(64 * MiB, headroom / 8))
    // Budget a second copy of queued data and 64 MiB per worker isolate.
    const slots = Math.floor((headroom - 2 * byteLimit) / (64 * MiB))
    const cpuSlots = cores - Math.ceil(cores / 4) - Math.round(cores * external)
    return { capacity: Math.max(0, Math.min(slots, cpuSlots)), byteLimit }
  }
  return Object.assign(sample, {ready: read.ready})
}
