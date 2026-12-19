import { createWorkerClient } from '../data/client.js';

export async function runDrawingLayout(worker, payload, signal, { unavailable, timeout, milliseconds = 15_000, progress }) {
  const client = createWorkerClient(worker, unavailable);
  const dispose = () => client.close();
  // Keep slow first downloads separate from the deadline for processing a
  // drawing. A worker reports its first phase after its dependencies load.
  let loading = true;
  let expired = false;
  const expire = () => { expired = true; dispose(); };
  let timer = setTimeout(expire, 120_000);
  signal.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    progress?.({ phase: 'loading' });
    return await client.call('layout', payload, (state) => {
      if (loading) {
        loading = false;
        clearTimeout(timer);
        timer = setTimeout(expire, milliseconds);
      }
      progress?.(state);
    });
  } catch {
    signal.throwIfAborted();
    return { issue: { code: expired && !loading ? timeout : unavailable } };
  } finally {
    signal.removeEventListener('abort', dispose);
    clearTimeout(timer);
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
