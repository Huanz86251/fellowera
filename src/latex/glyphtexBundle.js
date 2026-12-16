import { TexEngine } from 'glyphtex-engine';
import { glyphtexAssets } from './runtime-config.js';

const runtimeCacheName = (scope) => 'strata-latex-offline-v2:' + scope.href;

async function verifiedBytes(response, expected) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return actual === expected ? bytes : null;
}

export async function loadGlyphtexBundle({ url, sha256 }, scope, asset) {
  const read = async () => new Uint8Array(await (await asset(url)).arrayBuffer());
  const locks = globalThis.navigator?.locks;
  if (!scope || url.href !== new URL('../' + glyphtexAssets + 'tectonic-bundle.tar.gz', scope).href ||
    !globalThis.caches || !globalThis.crypto?.subtle) return read();

  const cacheName = runtimeCacheName(scope);
  const store = await caches.open(cacheName).catch(() => null);
  if (!store) return read();

  async function load(locked) {
    const cached = await store.match(url).catch(() => null);
    if (cached) {
      const bytes = await verifiedBytes(cached, sha256).catch(() => null);
      if (bytes) return bytes;
      // Without a lock, a successful verification in another tab could have replaced this entry.
      if (locked) await store.delete(url).catch(() => {});
    }
    const reload = { cache: 'reload' };
    let bytes = await verifiedBytes(await asset(url, cached ? reload : undefined), sha256);
    if (!bytes && !cached) bytes = await verifiedBytes(await asset(url, reload), sha256);
    if (!bytes) throw new Error('Could not verify the local XeLaTeX bundle.');
    try { await store.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/gzip' } })); }
    catch { /* The verified archive is available for the current compile. */ }
    return bytes;
  }

  // Dedicated workers can share the cached archive even without an active service worker controller.
  if (!locks?.request) return load(false);
  let acquired = false;
  return locks.request(cacheName + ':' + url.href, () => {
    acquired = true;
    return load(true);
  }).catch((error) => {
    if (acquired) throw error;
    return load(false);
  });
}

function completeWasm(response) {
  return response.status === 200 && !response.headers.has('Content-Range') &&
    response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/wasm';
}

function release(response) {
  if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {});
}

async function loadReusableGlyphtex(response) {
  const module = await WebAssembly.compileStreaming(response);
  const openEngine = () => TexEngine.load(module);
  return { engine: await openEngine(), openEngine };
}

export async function loadGlyphtexWasm(url, scope, asset) {
  const store = scope && await globalThis.caches?.open(runtimeCacheName(scope)).catch(() => null);
  const cached = await store?.match(url, { ignoreVary: true }).catch(() => null);
  if (cached) {
    try {
      if (completeWasm(cached)) return await loadReusableGlyphtex(cached);
    } catch { /* A saved binary can fail WebAssembly validation or the engine ABI check. */ }
    release(cached);
  }

  // Replace an unusable entry only after accepting the complete new binary.
  const response = await asset(url, cached ? { cache: 'reload' } : undefined);
  const copy = store && completeWasm(response) ? response.clone() : null;
  try {
    const runtime = await loadReusableGlyphtex(response);
    if (copy) await store.put(url, copy).catch(() => {});
    return runtime;
  } finally {
    release(response);
    release(copy);
  }
}
