import { Worker } from 'node:worker_threads';

export interface Lease {file: string; closed: boolean}
export interface Options {
  bytes: number; owner?: string; signal?: AbortSignal; transfer?: ArrayBuffer[];
  /** Materialize large derived inputs only while holding an admission credit. */
  prepare?: (revoked: () => boolean) => Promise<{payload: unknown; transfer?: ArrayBuffer[]} | undefined>;
}
type Budget = {capacity: number; byteLimit: number};
type Result = {value: unknown} | undefined;
interface Task {
  id: number; lease: Lease; kind: string; payload: unknown; options: Options;
  resolve: (result: Result) => void; timer: NodeJS.Timeout; cancel: () => void;
}
interface Slot {worker: Worker; file: string; task?: Task; idleSince: number; stopping?: Promise<void>}

// One budget, even for independent split entries. Each Worker executes only the
// kernel set bundled with its own package generation. No Cordis code in the Worker.
export class ElasticPool {
  private readonly sample: (running: number) => Budget;
  private readonly sampleMs: number;
  private readonly idleMs: number;
  private readonly timeoutMs: number;
  private readonly leases = new Set<Lease>();
  private readonly slots = new Set<Slot>();
  private readonly pending = new Set<Task>();
  private readonly preparing = new Map<Promise<void>, Lease>();
  private ready?: Promise<void>;
  private readonly queues = new Map<string, Task[]>();
  private readonly cooldown = new Map<string, number>();
  private used = 0;
  private sequence = 0;
  private budget: Budget = {capacity: 0, byteLimit: 0};
  private nextSample = 0;
  private nextLaunch = 0;
  private monitor?: NodeJS.Timeout;
  private expand?: NodeJS.Timeout;

  constructor(sample: ((running: number) => Budget) & {ready?: Promise<void>}, timing: {sampleMs?: number; idleMs?: number; timeoutMs?: number} = {}) {
    this.sample = sample;
    this.ready = sample.ready?.then(() => { this.ready = undefined; this.nextSample = 0; });
    this.sampleMs = timing.sampleMs ?? 500;
    this.idleMs = timing.idleMs ?? 5000;
    this.timeoutMs = timing.timeoutMs ?? 5000;
  }

  stats() {
    return {workers: this.slots.size, bytes: this.used, queued: this.pending.size - this.busy()};
  }

  get unused() { return !this.leases.size && !this.slots.size; }

  private busy() {
    let n = 0;
    for (const slot of this.slots) if (slot.task) n++;
    return n;
  }

  private refresh() {
    const now = performance.now();
    if (now < this.nextSample) return;
    this.nextSample = now + this.sampleMs;
    try { this.budget = this.sample(this.busy()); }
    catch { this.budget = {capacity: 0, byteLimit: 0}; }
  }

  private admits(lease: Lease, options: Options) {
    if (lease.closed || options.signal?.aborted) return false;
    this.refresh();
    const {capacity, byteLimit} = this.budget;
    return capacity >= 1 && this.pending.size + this.preparing.size < capacity * 5
      && Number.isSafeInteger(options.bytes) && options.bytes > 0 && options.bytes <= 16 * 1024 ** 2
      && this.used + options.bytes <= byteLimit && performance.now() >= (this.cooldown.get(lease.file) ?? 0);
  }

  async submit(lease: Lease, kind: string, payload: unknown, options: Options): Promise<Result> {
    if (lease.closed || options.signal?.aborted) return;
    this.leases.add(lease);
    if (!this.admits(lease, options)) return;
    if (this.ready || options.prepare) {
      const credit = Promise.withResolvers<void>();
      this.preparing.set(credit.promise, lease);
      this.used += options.bytes;
      try {
        if (this.ready) await this.ready;
        this.refresh();
        const revoked = () => lease.closed || !!options.signal?.aborted;
        if (revoked() || !this.budget.capacity || this.used > this.budget.byteLimit) return;
        if (options.prepare) {
          const input = await options.prepare(revoked);
          if (!input) return;
          payload = input.payload;
          options = {...options, transfer: input.transfer, prepare: undefined};
        }
      } finally {
        this.used -= options.bytes;
        this.preparing.delete(credit.promise);
        credit.resolve();
      }
      // Transfer the credit synchronously; availability can change while preparing.
      if (!this.admits(lease, options)) return;
    }
    const key = options.owner ?? kind;
    return new Promise(resolve => {
      const cancel = () => this.abort(task);
      const task: Task = {id: ++this.sequence, lease, kind, payload, options, resolve, cancel,
        timer: setTimeout(cancel, this.timeoutMs)};
      options.signal?.addEventListener('abort', cancel, {once: true});
      this.used += options.bytes;
      this.pending.add(task);
      const queue = this.queues.get(key) ?? [];
      queue.push(task);
      this.queues.set(key, queue);
      this.monitor ??= setInterval(() => this.pump(), this.sampleMs).unref();
      this.pump();
    });
  }

  // Remove from the front and rotate the owner behind the other callers.
  private dequeue(task: Task) {
    const key = task.options.owner ?? task.kind;
    const queue = this.queues.get(key)!;
    queue.splice(queue.indexOf(task), 1);
    this.queues.delete(key);
    if (queue.length) this.queues.set(key, queue);
  }

  private finish(task: Task, result?: Result) {
    if (!this.pending.delete(task)) return;
    clearTimeout(task.timer);
    task.options.signal?.removeEventListener('abort', task.cancel);
    this.used -= task.options.bytes;
    task.resolve(result);
  }

  private discard(task: Task) {
    if (!this.pending.has(task)) return;
    const assigned = [...this.slots].find(slot => slot.task === task);
    if (assigned) this.stop(assigned);
    else { this.dequeue(task); this.finish(task); }
  }

  private abort(task: Task) {
    this.discard(task);
    this.pump();
  }

  private stop(slot: Slot) {
    if (slot.stopping) return;
    if (slot.task) { this.finish(slot.task); slot.task = undefined; }
    // Count a terminating isolate against the CPU budget until it really exits.
    slot.stopping = slot.worker.terminate().then(() => {}, () => {}).finally(() => {
      this.slots.delete(slot);
      this.pump();
    });
  }

  private launch(file: string) {
    // Don't start a CPU's worth of isolates just because one callback enqueued a burst.
    this.nextLaunch = performance.now() + 20;
    const worker = new Worker(new URL(file), {env: {}, execArgv: [], name: 'extras-compute',
      resourceLimits: {maxOldGenerationSizeMb: 128}});
    const slot: Slot = {worker, file, idleSince: 0};
    this.slots.add(slot);
    const failed = () => {
      if (slot.stopping) return;
      this.cooldown.set(file, performance.now() + 1000);
      this.stop(slot);
    };
    worker.on('error', failed).on('messageerror', failed).once('exit', failed);
    worker.on('message', message => {
      if (slot.stopping) return;
      const task = slot.task;
      if (!task || message?.id !== task.id) return failed();
      slot.task = undefined;
      slot.idleSince = performance.now();
      worker.unref();
      this.finish(task, Object.hasOwn(message, 'value') ? {value: message.value} : undefined);
      this.pump();
    });
    return slot;
  }

  private pump() {
    if (!this.pending.size && !this.slots.size) {
      clearInterval(this.monitor); this.monitor = undefined;
      clearTimeout(this.expand); this.expand = undefined;
      return;
    }
    // Idle retirement needs only the clock, not another system-wide CPU probe.
    if (this.pending.size) this.refresh();
    const now = performance.now();
    const {capacity, byteLimit} = this.budget;
    let active = 0;
    for (const slot of this.slots) if (!slot.stopping && slot.task) active++;
    for (const slot of this.slots) {
      if (slot.stopping || slot.task) continue;
      if (active >= capacity || now - slot.idleSince >= this.idleMs) this.stop(slot);
      else active++;
    }
    while (this.queues.size) {
      const task = this.queues.values().next().value![0];
      const file = task.lease.file;
      if (capacity < 1 || this.used > byteLimit || now < (this.cooldown.get(file) ?? 0)) {
        this.dequeue(task); this.finish(task); continue;
      }
      const idle = [...this.slots].filter(s => !s.task && !s.stopping);
      let slot = idle.find(s => s.file === file);
      if (!slot && this.slots.size >= capacity) {
        if (idle.length && ![...this.slots].some(s => s.stopping)) this.stop(idle[0]);
        return;
      }
      if (!slot && now < this.nextLaunch) {
        this.expand ??= setTimeout(() => { this.expand = undefined; this.pump(); }, this.nextLaunch - now);
        return;
      }
      this.dequeue(task);
      try {
        slot ??= this.launch(file);
        slot.task = task;
        slot.worker.ref();
        slot.worker.postMessage({id: task.id, kind: task.kind, payload: task.payload}, task.options.transfer ?? []);
      } catch {
        if (slot) this.stop(slot);
        else this.cooldown.set(file, performance.now() + 1000);
        this.finish(task);
      }
    }
  }

  async release(lease: Lease) {
    lease.closed = true;
    this.leases.delete(lease);
    for (const task of [...this.pending]) if (task.lease === lease) this.discard(task);
    if (![...this.leases].some(other => other.file === lease.file)) {
      this.cooldown.delete(lease.file);
      for (const slot of this.slots) if (slot.file === lease.file) this.stop(slot);
    }
    this.pump();
    await Promise.all([
      ...[...this.preparing].filter(([, owner]) => owner === lease).map(([credit]) => credit),
      ...[...this.slots].filter(s => s.file === lease.file).map(s => s.stopping),
    ]);
  }
}
