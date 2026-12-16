import workerSource from './pdf.worker.js?worker&url';

let warmed;
export function preloadPdfParser(signal) {
  // Vite development workers have relative imports. Only bundle URLs are self-contained.
  if (!import.meta.env.PROD || typeof Worker === 'undefined') return undefined;
  warmed ??= previewScript(workerSource, signal).catch(() => {
    warmed = undefined;
    return null; // Fall back to the standard PDF.js worker URL.
  });
  return warmed;
}

// A direct Worker request under /assets/ can fall outside the workbench's
// service worker scope. Fetch both scripts from the controlled page instead.
export async function previewScript(url, signal) {
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', signal });
  if (response.status !== 200 || !/^(?:application|text)\/(?:x-)?(?:java|ecma)script$/i.test(
    response.headers.get('content-type')?.split(';')[0].trim() ?? '')) {
    throw new Error('The cached PDF renderer is unavailable. Open the workbench while connected.');
  }
  return response.blob();
}
