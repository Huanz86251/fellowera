import { openProjectArchive } from './archive.js';
import { cacheArchivedPublicFonts } from './publicFont.js';

// A small ZIP can expand to the full project budget. Keep decompression,
// integrity checks, decoding and source inspection off the interface thread.
export async function importArchive(file, { onProgress, signal, ...options } = {}) {
  signal?.throwIfAborted();
  const fallback = () => openProjectArchive(file, { ...options, onProgress, onPublicFontAssets: cacheArchivedPublicFonts });
  let worker;
  try {
    worker = new Worker(new URL('./importArchive.worker.js', import.meta.url), { type: 'module' });
  } catch {
    return fallback();
  }
  let aborted;
  try {
    return await new Promise((resolve, reject) => {
      let started = false;
      aborted = () => reject(signal.reason);
      signal?.addEventListener('abort', aborted, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.progress) {
          started = true;
          onProgress?.(data.progress);
        } else if (data.failure) {
          reject(Object.assign(new Error(data.failure.message), data.failure));
        } else {
          // Structured cloning drops the null prototype of the file map.
          Object.setPrototypeOf(data.archive.files, null);
          resolve(data.archive);
        }
      };
      worker.onmessageerror = () => reject(new Error('The browser could not receive the project archive.'));
      worker.onerror = (event) => {
        event.preventDefault();
        // Only retry locally if this browser could not load the worker script.
        if (!started) resolve(fallback());
        else reject(new Error(event.message));
      };
      worker.postMessage({ file, options, root: new URL('../', document.baseURI).href });
    });
  } finally {
    signal?.removeEventListener('abort', aborted);
    worker.terminate();
  }
}
