import { parentPort, threadId } from 'node:worker_threads';
parentPort.on('message', ({id, kind, payload}) => {
  if (kind === 'exit') process.exit(1);
  if (kind === 'error') throw Error('fixture failure');
  if (kind === 'stall') return;
  setTimeout(() => parentPort.postMessage({id, value: {threadId, payload, env: Object.keys(process.env), argv: process.execArgv}}), payload.delay ?? 0);
});
