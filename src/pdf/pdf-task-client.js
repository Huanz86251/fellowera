import { createWorkerClient } from '../data/client.js';

export async function runPdfTask(makeWorker, stoppedMessage, action, payload, signal, onProgress) {
  signal.throwIfAborted();
  const worker = openPdfTaskClient(makeWorker, stoppedMessage);
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await worker.call(action, payload, onProgress);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

// Only opt in processors whose jobs own all document state. A busy or failed
// processor is always terminated on release, so cancellation stays immediate.
export function reusablePdfProcessor(create, idleMs = 30_000) {
  let idle;
  return {
    acquire(message) {
      const client = idle?.client ?? createWorkerClient(create(), message);
      clearTimeout(idle?.timer);
      idle = null;
      let pending = 0, closed = false, failed = false;
      return {
        async call(...args) {
          if (closed) throw new DOMException('Document closed.', 'AbortError');
          pending++;
          try { return await client.call(...args); }
          catch (error) { failed = true; throw error; }
          finally { pending--; }
        },
        close() {
          if (closed) return;
          closed = true;
          if (failed || pending || idle) { client.close(); return; }
          idle = { client, timer: setTimeout(() => { client.close(); idle = null; }, idleMs) };
        },
      };
    },
  };
}

export function openPdfTaskClient(makeWorker, message) {
  return makeWorker.acquire ? makeWorker.acquire(message) : createWorkerClient(makeWorker(), message);
}
