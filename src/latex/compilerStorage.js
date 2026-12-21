// These two directories contain replaceable TeX Live packages. Neither the
// parent directories nor the rest of the origin belong to the compiler.
const oldDirectory = 'siglum-files';
const sharedDirectory = 'bundle-cache';
const generatedBundle = /^tl2026-(?:r1|[a-f\d]{16})-[\w.+-]+\.data$/u;
const wasmBuckets = new Set(['siglum-wasm-tl2026-v2', 'siglum-wasm-tl2026-v3']);

async function directory(root, namespace, create = false) {
  try {
    const parent = await root.getDirectoryHandle(namespace, { create });
    return await parent.getDirectoryHandle('bundles', { create });
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
}

async function identical(source, target) {
  if (source.size !== target.size || !source.size) return false;
  const block = 1024 * 1024;
  for (let start = 0; start < source.size; start += block) {
    const [a, b] = await Promise.all([source, target].map(file => file.slice(start, start + block).arrayBuffer()));
    const left = new Uint8Array(a);
    const right = new Uint8Array(b);
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  }
  return true;
}

async function moveBundle(old, target, name, handle) {
  let existing;
  try { existing = await target.getFileHandle(name); }
  catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    if (handle.move) return handle.move(target, name);
  }
  const source = await handle.getFile();
  if (!existing) {
    existing = await target.getFileHandle(name, { create: true });
    await source.stream().pipeTo(await existing.createWritable());
  }
  // Keep distinct files or interrupted copies. Equal lengths alone are not
  // sufficient evidence that the older cached bundle can be removed.
  if (await identical(source, await existing.getFile())) await old.removeEntry(name);
}

export async function migrateTexBundles(storage = globalThis.navigator?.storage) {
  try {
    const root = await storage?.getDirectory?.();
    const old = root && await directory(root, oldDirectory);
    if (!old) return;
    const shared = await directory(root, sharedDirectory, true);
    for await (const [name, handle] of old.entries()) {
      if (handle.kind === 'file' && generatedBundle.test(name)) {
        await moveBundle(old, shared, name, handle).catch(() => {});
      }
    }
  } catch { /* A blocked or read-only cache must not prevent compilation. */ }
}

export async function clearCompilerCache({ storage = globalThis.navigator?.storage, caches = globalThis.caches } = {}) {
  let failed = false;
  try {
    for (const name of await caches?.keys() ?? []) {
      if (wasmBuckets.has(name)) await caches.delete(name);
    }
  } catch { failed = true; }
  try {
    const root = await storage?.getDirectory?.();
    if (root) for (const namespace of [oldDirectory, sharedDirectory]) {
      const bundles = await directory(root, namespace);
      if (!bundles) continue;
      for await (const [name, handle] of bundles.entries()) {
        if (handle.kind !== 'file' || !generatedBundle.test(name)) continue;
        try { await bundles.removeEntry(name); }
        catch (error) { if (error.name !== 'NotFoundError') failed = true; }
      }
    }
  } catch { failed = true; }
  return !failed;
}
