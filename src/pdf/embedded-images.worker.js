import { openEmbeddedImages } from './embedded-images.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';

let opening;
let loading;

async function loadSelection(source, id) {
  if (!source?.load) return { status: 'unsupported', reason: source?.reason ?? 'selection' };
  const previous = loading;
  previous?.controller.abort();
  const controller = new AbortController();
  const result = (async () => {
    // Wait for the previous inflater or encoder to release its buffers.
    await previous?.result.catch(() => {});
    controller.signal.throwIfAborted();
    return source.load(id, controller.signal);
  })();
  const current = { controller, result };
  loading = current;
  try { return await result; }
  finally { if (loading === current) loading = null; }
}

installPdfTaskWorker(async (action, payload, report) => {
  if (action === 'open') {
    if (opening) return { status: 'unsupported', reason: 'selection' };
    opening = openEmbeddedImages(payload, report);
    const { status, pages, reason } = await opening;
    return status === 'ready' ? { status, pages } : { status, reason };
  }
  const source = await opening;
  if (action === 'scan') {
    loading?.controller.abort();
    return source?.scan?.(payload?.page) ?? { status: 'unsupported', reason: source?.reason ?? 'selection', images: [] };
  }
  if (action === 'load') return loadSelection(source, payload?.id);
  throw new Error('Unknown embedded image operation.');
});
