import { listen } from './worker.ts';

// Development entry. Release builds statically include only their selected kernels.
listen({
  compact: async payload => (await import('../modules/compact-context/compute-task.ts')).compute(payload),
  timezone: async payload => (await import('../modules/host-timezone/compute-task.ts')).compute(payload),
  policy: async payload => (await import('../shared-compaction/compute-task.ts')).compute(payload),
});
