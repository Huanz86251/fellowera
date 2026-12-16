import { pdfWorkerUrl, startPdf } from '../pdf/engine.js';

// With service workers disabled the first PDF may arrive after going
// offline (e.g. fixing an initial compile error). Keep only the versioned
// renderer script in this tab, never a document or a running worker.
let tabWorker;
export function warmTabPdfWorker() {
  // An isolated network can still serve this origin. Trust the response,
  // even when Chromium reports that the device has no Internet access.
  if (tabWorker) return;
  tabWorker = fetch(pdfWorkerUrl, { mode: 'same-origin', signal: AbortSignal.timeout(15000) })
    .then(response => {
      if (!response.ok || !/^(?:application|text)\/(?:x-)?(?:java|ecma)script\b/i.test(response.headers.get('content-type'))) {
        throw new Error('PDF worker unavailable');
      }
      return response.blob();
    })
    .catch(() => { tabWorker = undefined; return null; });
}

export function openCompiledPdf(blob, signal, password, { workerRendering = false } = {}) {
  const controlled = Boolean(navigator.serviceWorker?.controller);
  return startPdf(blob, signal, password, {
    assetBase: new URL('../', document.baseURI),
    cachedWorker: controlled,
    workerScript: controlled ? undefined : tabWorker,
    workerRendering: workerRendering && (controlled || navigator.onLine),
  });
}
