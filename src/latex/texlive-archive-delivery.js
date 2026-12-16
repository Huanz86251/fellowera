import { runtimeRelease, runtimeTexLiveYear } from './runtime-config.js';
import { pinnedTexLiveArchives } from './texlive-packages.js';

export const siglumPackageRoot = 'https://packages.siglum.org/releases/' + runtimeRelease;
export const maxTexLiveArchiveBytes = 25 * 1024 * 1024;
const idleMilliseconds = 8_000;

async function readPinnedArchive(url, sha256, { signal, onProgress, switchingSource = false, cache = 'no-store' }) {
  const source = new AbortController();
  const transferSignal = signal ? AbortSignal.any([signal, source.signal]) : source.signal;
  let idle;
  let previous = performance.now();
  let value = 0;
  let max;
  const report = (downloadComplete = false) => onProgress?.({ value, max, switchingSource, downloadComplete });
  const resetIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => source.abort(), idleMilliseconds);
  };
  resetIdle();
  try {
    transferSignal.throwIfAborted();
    report();
    const response = await fetch(url, { signal: transferSignal, credentials: 'omit', cache,
      redirect: 'error', referrerPolicy: 'no-referrer' });
    const encoding = response.headers.get('Content-Encoding');
    const length = Number(response.headers.get('Content-Length'));
    if (!encoding || encoding === 'identity') {
      if (Number.isSafeInteger(length) && length > 0) max = length;
    }
    if (response.status !== 200 || !response.body || response.redirected || response.headers.has('Content-Range') ||
        max > maxTexLiveArchiveBytes) {
      void response.body?.cancel().catch(() => {});
      return null;
    }

    const reader = response.body.getReader();
    const chunks = [];
    try {
      for (;;) {
        const { done, value: chunk } = await reader.read();
        transferSignal.throwIfAborted();
        if (done) break;
        if (!chunk.byteLength) continue;
        value += chunk.byteLength;
        if (value > maxTexLiveArchiveBytes || value > max) return null;
        chunks.push(chunk);
        resetIdle();
        const now = performance.now();
        if (now - previous >= 100) {
          report();
          previous = now;
        }
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    clearTimeout(idle);
    if (!value || (max !== undefined && value !== max)) return null;
    const bytes = new Uint8Array(value);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    transferSignal.throwIfAborted();
    if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== sha256) return null;
    return new Response(bytes, { headers: { 'Content-Type': 'application/x-xz', 'Content-Length': String(value) } });
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(idle);
    source.abort();
    if (!signal?.aborted) report(true);
  }
}

export async function fetchPinnedTexLiveArchive(root, name, { external, signal, onProgress } = {}) {
  if (!Object.hasOwn(pinnedTexLiveArchives, name)) return null;
  const sha256 = pinnedTexLiveArchives[name];
  const archive = '/api/texlive/' + name;
  const route = archive + '?tlYear=' + runtimeTexLiveYear;
  const offline = globalThis.navigator?.onLine === false;
  // A previously prepared offline worker can have the original same-origin URL.
  const local = await readPinnedArchive(root + (offline ? archive : route), sha256, {
    signal, onProgress, cache: offline ? 'default' : 'no-store',
  });
  if (local || !external || offline) return local;
  return readPinnedArchive(siglumPackageRoot + route, sha256, { signal, onProgress, switchingSource: true });
}
