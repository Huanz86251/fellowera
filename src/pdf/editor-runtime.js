import wasmUrl from '@embedpdf/engine-runtime-wasm32/embedpdf.wasm?url&no-inline';

let warm;
// A landing page can be opened long before a file is chosen. Keep only the
// compressed response and let the first editor join an in-flight transfer.
export function preloadEditorRuntime(signal) {
  if (warm || !import.meta.env.PROD || typeof DecompressionStream !== 'function') return;
  const request = fetch(wasmUrl + '.gz', { mode: 'same-origin', priority: 'low', signal })
    .then(async response => response.ok ? new Response(await response.blob(), { headers: response.headers }) : null)
    .catch(() => null);
  warm = request;
  signal.addEventListener('abort', () => { if (warm === request) warm = null; }, { once: true });
}

// The static host serves WASM with no-transform. Publish a gzip sibling next
// to the fingerprinted original and use the same URL in every PDF worker.
export async function fetchEditorRuntime(signal) {
  if (import.meta.env.PROD && typeof DecompressionStream === 'function') {
    try {
      const request = warm;
      warm = null;
      const packed = await request ?? await fetch(wasmUrl + '.gz', { signal, mode: 'same-origin' });
      if (packed.ok && packed.body && !packed.headers.get('content-type')?.includes('text/html')) {
        const body = packed.headers.get('content-encoding')?.includes('gzip') ? packed.body :
          packed.body.pipeThrough(new DecompressionStream('gzip'), { signal });
        return new Response(body, { headers: { 'Content-Type': 'application/wasm' } });
      }
      await packed.body?.cancel();
    } catch {
      signal?.throwIfAborted();
    }
  }
  return fetch(wasmUrl, { signal, mode: 'same-origin' });
}

export async function editorRuntimeBytes() {
  const response = await fetchEditorRuntime();
  if (!response.ok) throw new Error('The local PDF editing engine could not be loaded.');
  return response.arrayBuffer();
}
