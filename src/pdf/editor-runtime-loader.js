import { createTransfer } from '../shared/download-progress.js';

// Count exactly one stream, before unpacking the static gzip sibling. Fetch
// may already have decoded HTTP compression, in which case the size is unknown.
async function requestRuntime(url, signal, report, preload = false) {
  const name = url.split(/[?#]/u, 1)[0].split('/').pop();
  const transfer = report && createTransfer([{ name }], report);
  transfer?.start(name);
  const response = await fetch(url, { mode: 'same-origin', signal, ...(preload && { priority: 'low' }) });
  if (!transfer || !response.ok || !response.body) return response;
  const body = transfer.stream(name, response).pipeThrough(new TransformStream({
    flush() { transfer.finish(name); },
  }), { signal });
  return new Response(body, { headers: response.headers });
}

// Size after decompression of the pinned @embedpdf runtime.
export const editorRuntimeSize = 7_880_343;

export function editorRuntimeLoader(wasmUrl, packed, expectedBytes = editorRuntimeSize) {
  let warm;

  // A landing page may be open for a long time. Keep only the packed copy,
  // and let the first editor join a pending transfer without a second request.
  function preloadEditorRuntime(signal) {
    if (warm || !packed || signal.aborted) return;
    const entry = { stop: new AbortController() };
    const discard = () => {
      if (warm === entry) warm = null;
      entry.stop.abort();
    };
    // The idle preload has a short deadline. Once the editor claims it, the
    // user's cancellation signal should own the request even on a slow link.
    entry.claim = () => signal.removeEventListener('abort', discard);
    signal.addEventListener('abort', discard, { once: true });
    entry.request = requestRuntime(wasmUrl + '.gz', entry.stop.signal, progress => {
      entry.progress = progress;
      entry.report?.(progress);
    }, true).then(async response =>
      response.ok ? new Response(await response.blob(), { headers: response.headers }) : null
    ).catch(() => null);
    warm = entry;
  }

  async function takePacked(signal, report) {
    const entry = warm;
    if (!entry) return requestRuntime(wasmUrl + '.gz', signal, report);
    warm = null;
    entry.claim();
    const cancel = () => entry.stop.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      entry.report = report;
      if (entry.progress && !entry.progress.completed) report?.(entry.progress);
      return await entry.request;
    } finally {
      entry.report = null;
      signal?.removeEventListener('abort', cancel);
    }
  }

  async function fetchEditorRuntime(signal, report) {
    signal?.throwIfAborted();
    if (packed) {
      try {
        const response = await takePacked(signal, report);
        signal?.throwIfAborted();
        if (response?.ok && response.body && !response.headers.get('content-type')?.includes('text/html')) {
          const body = response.headers.get('content-encoding')?.toLowerCase().includes('gzip') ? response.body :
            response.body.pipeThrough(new DecompressionStream('gzip'), { signal });
          // A successful status can still hide a broken stream or gzip trailer.
          // Finish decoding here while the raw sibling is still an option.
          const runtime = await new Response(body).blob();
          signal?.throwIfAborted();
          if (runtime.size === expectedBytes) {
            return new Response(runtime, { headers: { 'Content-Type': 'application/wasm' } });
          }
        } else await response?.body?.cancel();
      } catch { /* Fall back to the original WASM unless canceled. */ }
      signal?.throwIfAborted();
    }
    return requestRuntime(wasmUrl, signal, report);
  }

  return { fetchEditorRuntime, preloadEditorRuntime };
}
