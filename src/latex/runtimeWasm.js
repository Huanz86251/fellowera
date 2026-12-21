import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { busyTexStaticPin, busyTexWasmPin, runtimeRelease } from './runtime-config.js';
import { observeRuntimeTransfer } from './runtimeTransfer.js';

const legacyWasmCache = 'siglum-wasm-tl2026-v2';
const sharedWasmCache = 'siglum-wasm-tl2026-v3';
const staticDownloadIdleMs = 18_000;

function pairedRuntimeCache(url) {
  const origin = globalThis.location?.origin;
  if (!/^https?:\/\//u.test(origin ?? '') || !globalThis.crypto?.subtle) return null;
  const path = `runtime/releases/${runtimeRelease}/${busyTexWasmPin.path}`;
  const published = `${origin}/latex/${path}`;
  const pilot = `${origin}/latex-pilot/${path}`;
  if (url !== published && url !== pilot) return null;
  return {
    key: `${origin}/latex/runtime-cache/${runtimeRelease}/${busyTexWasmPin.sha256}/${busyTexWasmPin.bytes}/busytex.wasm`,
    sibling: url === published ? pilot : published,
    staticUrl: `${origin}/${busyTexStaticPin.path}`,
  };
}

function partialResponse(response) {
  return response.status === 206 || response.headers.has('Content-Range');
}

function downloadFailure(response) {
  const partial = partialResponse(response);
  const reason = partial ? 'WASM fetch returned a partial response' : 'WASM fetch failed';
  const failure = new Error(`${reason}: ${response.status} ${response.statusText}`.trim());
  if (response.status === 429 || response.status === 503) {
    const value = response.headers.get('Retry-After')?.trim();
    const now = Date.now();
    const time = /^\d+$/.test(value ?? '') ? now + Number(value) * 1000 : Date.parse(value);
    const retryAt = Number.isSafeInteger(time) && time <= 8.64e15 ? Math.max(time, now) : undefined;
    failure.runtimeDownload = { status: response.status, retryAt };
  } else if (partial) {
    failure.runtimeDownload = { status: response.status };
  }
  return failure;
}

function release(response) {
  if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
}

function completeResponse(response) {
  return response?.status === 200 && !partialResponse(response);
}

function verifyRuntimeModule(module, unusedBody) {
  // The pinned BusyTeX worker requires its exported memory.
  if (!WebAssembly.Module.exports(module).some(({ name, kind }) => name === 'memory' && kind === 'memory')) {
    if (unusedBody) release(unusedBody);
    throw Object.assign(new Error('The BusyTeX engine response is missing its memory export.'), { assetRecovery: true });
  }
}

function runtimePinMismatch() {
  return Object.assign(new Error('The BusyTeX engine bytes differ from the pinned release.'), { assetRecovery: true });
}

async function verifyPinnedBytes(bytes, signal) {
  signal.throwIfAborted();
  if (bytes.byteLength !== busyTexWasmPin.bytes) throw runtimePinMismatch();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  signal.throwIfAborted();
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (sha256 !== busyTexWasmPin.sha256) throw runtimePinMismatch();
}

async function readPinnedBytes(response, signal) {
  if (!response.body) throw runtimePinMismatch();
  const bytes = new Uint8Array(busyTexWasmPin.bytes);
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    let offset = 0;
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return bytes.subarray(0, offset);
      if (value.byteLength > bytes.byteLength - offset) throw runtimePinMismatch();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}

async function storeRuntime(cache, url, body, signal) {
  let stop;
  const interrupted = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  const stored = Promise.resolve(body).then((bytes) => {
    signal.throwIfAborted();
    // Commit a standalone response constructed from the validated download.
    return cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }));
  });
  let committed = false;
  try { await Promise.race([stored, interrupted]); committed = true; }
  catch { /* The compiled engine remains usable when optional cache storage fails. */ }
  finally { signal.removeEventListener('abort', stop); }
  signal.throwIfAborted();
  return committed;
}

async function compileBytes(response, signal, save) {
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  const module = await WebAssembly.compile(bytes);
  signal.throwIfAborted();
  verifyRuntimeModule(module);
  if (save) await save(bytes);
  return module;
}

async function compileResponse(response, signal, save) {
  if (signal.aborted) release(response);
  signal.throwIfAborted();
  if (typeof WebAssembly.compileStreaming !== 'function') return compileBytes(response, signal, save);
  // The buffered fallback must use the same download, even when streaming consumes its body.
  const backup = response.clone();
  let module;
  try { module = await WebAssembly.compileStreaming(response); }
  catch {
    release(response);
    if (signal.aborted) {
      release(backup);
      signal.throwIfAborted();
    }
    return compileBytes(backup, signal, save);
  }
  if (signal.aborted) release(backup);
  signal.throwIfAborted();
  verifyRuntimeModule(module, backup);
  if (save) await save(backup.arrayBuffer());
  else release(backup);
  return module;
}

async function openRuntimeCache(name, signal) {
  const cache = await globalThis.caches?.open(name).catch(() => null);
  signal.throwIfAborted();
  return cache;
}

async function loadLegacyCache(cache, url, signal) {
  const cached = await cache?.match(url).catch(() => null);
  signal.throwIfAborted();
  if (completeResponse(cached)) {
    try { return await compileResponse(cached, signal); }
    catch { signal.throwIfAborted(); }
  }
  if (cached) {
    release(cached);
    await cache.delete(url).catch(() => {});
    signal.throwIfAborted();
  }
  return null;
}

async function compilePinnedBytes(bytes, signal) {
  await verifyPinnedBytes(bytes, signal);
  const module = await WebAssembly.compile(bytes);
  signal.throwIfAborted();
  verifyRuntimeModule(module);
  return module;
}

async function tryStaticRuntime(url, signal, onProgress) {
  const hash = sha256.create();
  const idle = new AbortController();
  const attempt = AbortSignal.any([signal, idle.signal]);
  const report = (value, complete) => onProgress?.({ name: 'BusyTeX', value, max: busyTexStaticPin.bytes }, complete);
  let response;
  let timer;
  function waitForBytes() {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), staticDownloadIdleMs);
  }
  try {
    const decoder = new DecompressionStream('gzip');
    report(0);
    waitForBytes();
    response = await fetch(url, { signal: attempt, redirect: 'error', credentials: 'omit', cache: 'no-store' });
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (!completeResponse(response) || type !== 'application/octet-stream' || !response.body) return null;
    // The static response carries a gzip file, separate from HTTP content encoding.
    let received = 0;
    const transfer = observeRuntimeTransfer(response, onProgress && (({ value }, complete) => {
      if (value && !complete) report(value);
    }));
    const verified = transfer.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > busyTexStaticPin.bytes) throw runtimePinMismatch();
        waitForBytes();
        hash.update(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        if (received !== busyTexStaticPin.bytes || bytesToHex(hash.digest()) !== busyTexStaticPin.sha256) throw runtimePinMismatch();
      },
    }));
    const bytes = await readPinnedBytes(new Response(verified.pipeThrough(decoder)), attempt);
    clearTimeout(timer);
    report(received, true);
    const module = await compilePinnedBytes(bytes, signal);
    return { bytes, module };
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    hash.destroy();
    if (response) release(response);
  }
}

async function readPinnedCache(cache, key, signal) {
  const cached = await cache?.match(key).catch(() => null);
  if (signal.aborted && cached) release(cached);
  signal.throwIfAborted();
  if (!cached) return null;
  if (completeResponse(cached)) {
    try {
      const bytes = await readPinnedBytes(cached, signal);
      return { module: await compilePinnedBytes(bytes, signal), bytes };
    } catch { signal.throwIfAborted(); }
  }
  release(cached);
  return null;
}

async function retirePairedAliases(paired, url, signal) {
  // Retain other releases and nonstandard paths. A failed v3 write must
  // never discard the only working offline engine.
  const storage = globalThis.caches;
  try {
    if (storage?.has && !await storage.has(legacyWasmCache)) return;
    const legacy = await openRuntimeCache(legacyWasmCache, signal);
    if (!legacy) return;
    await Promise.all([url, paired.sibling].map(alias => legacy.delete(alias)));
    if (legacy.keys && !(await legacy.keys()).length) await storage.delete(legacyWasmCache);
  } catch { signal.throwIfAborted(); }
}

async function loadPairedCache(paired, url, signal) {
  const shared = await openRuntimeCache(sharedWasmCache, signal);
  const downloaded = await readPinnedCache(shared, paired.key, signal);
  if (downloaded) {
    await retirePairedAliases(paired, url, signal);
    return { module: downloaded.module };
  }

  const legacy = shared && globalThis.caches?.has && !await globalThis.caches.has(legacyWasmCache).catch(() => true) ? null :
    await openRuntimeCache(legacyWasmCache, signal);
  const previous = await readPinnedCache(legacy, url, signal) ?? await readPinnedCache(legacy, paired.sibling, signal);
  if (previous && shared && await storeRuntime(shared, paired.key, previous.bytes, signal)) {
    await retirePairedAliases(paired, url, signal);
  }
  return { module: previous?.module, cache: shared ?? legacy, key: shared ? paired.key : url };
}

export async function loadRuntimeWasm(url, signal, onProgress, onDownloadStart) {
  signal.throwIfAborted();
  const paired = pairedRuntimeCache(url);
  let cache, key = url, module;
  if (paired) {
    ({ cache, key, module } = await loadPairedCache(paired, url, signal));
  } else {
    cache = await openRuntimeCache(legacyWasmCache, signal);
    module = await loadLegacyCache(cache, url, signal);
  }
  signal.throwIfAborted();
  if (module) return module;

  onDownloadStart?.();
  signal.throwIfAborted();
  const response = await fetch(url, { signal });
  if (!completeResponse(response)) {
    release(response);
    signal.throwIfAborted();
    const failure = downloadFailure(response);
    if (paired && import.meta.env?.PROD && (response.status === 429 || response.status === 503)) {
      const recovered = await tryStaticRuntime(paired.staticUrl, signal, onProgress);
      if (recovered) {
        if (cache) await storeRuntime(cache, key, recovered.bytes, signal);
        return recovered.module;
      }
    }
    throw failure;
  }
  try {
    const save = paired ? async (body) => {
      const bytes = await body;
      await verifyPinnedBytes(bytes, signal);
      // A redirect outside the exact requested alias must not seed the shared cache.
      if (cache && (!response.url || response.url === url)) await storeRuntime(cache, key, bytes, signal);
    } : cache ? (body) => storeRuntime(cache, key, body, signal) : undefined;
    return await compileResponse(observeRuntimeTransfer(response, onProgress), signal, save);
  }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebAssembly.CompileError) error.assetRecovery = true;
    throw error;
  }
}
