import { parentPort } from 'node:worker_threads';

/** Only the build-selected, statically imported pure functions are callable. */
export function listen(kernels: Record<string, (payload: never) => unknown>) {
  const port = parentPort;
  if (!port) throw new Error('Extras compute requires a Worker');
  port.on('message', async ({id, kind, payload}) => {
    try {
      if (!Object.hasOwn(kernels, kind)) throw new Error('Unknown kernel');
      const value = await kernels[kind](payload as never);
      port.postMessage({id, value});
    } catch {
      // Never forward failure inputs or raw errors. Local validation remains authoritative.
      port.postMessage({id});
    }
  });
}
