import { createWorkerClient } from '../data/client.js';

export async function runDrawingLayout(worker, payload, signal, { unavailable, timeout, milliseconds = 15_000, progress }) {
  const client = createWorkerClient(worker, unavailable);
  const dispose = () => client.close();
  const deadline = AbortSignal.timeout(milliseconds);
  signal.addEventListener('abort', dispose, { once: true });
  deadline.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    return await client.call('layout', payload, progress);
  } catch {
    signal.throwIfAborted();
    return { issue: { code: deadline.aborted ? timeout : unavailable } };
  } finally {
    signal.removeEventListener('abort', dispose);
    deadline.removeEventListener('abort', dispose);
    dispose();
  }
}

export async function readDrawingText(file, limit, sizeCode, signal) {
  signal.throwIfAborted();
  if (file.size > limit) return { issue: { code: sizeCode } };
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
  catch { return { issue: { code: 'encoding' } }; }
}
