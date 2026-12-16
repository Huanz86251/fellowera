// Only a PDF that was actually displayed can be reused. Failed previews must be
// allowed to open a fresh reader on the next compile. Never retain a project here.
const painted = new WeakSet();

export function recordPdfPaint(blob, success) {
  if (success) painted.add(blob);
  else painted.delete(blob);
}

// A normal compile can reuse the last rendered static local paper. Explicit
// rebuilds, volatile TeX sources, a new day or a failed paint always run TeX.
export function reusableLocalOutput(result, now = Date.now()) {
  if (!result || !painted.has(result.pdf) || (!result.bibliography && !result.indexes) ||
      result.bibliographyRecovery || now < result.completedAt || now - result.completedAt > 300_000 ||
      new Date(now).toDateString() !== new Date(result.completedAt).toDateString()) return false;
  const volatile = /\\(?:time|(?:pdf)?(?:creationdate|elapsedtime|uniformdeviate|normaldeviate|randomseed)|directlua|pgfmath\w*random|currenttime|DTM\w*now)\b/i;
  return Object.values(result.project.files).every(file => typeof file !== 'string' || !volatile.test(file));
}

// Compare the previous immutable Blob a chunk at a time. Do not retain a second
// byte array, trust a PDF trailer ID, or reuse any of the prior build's source map.
async function matchesOutput(previous, bytes, signal) {
  const reader = previous.stream().getReader();
  let offset = 0;
  try {
    while (offset < bytes.byteLength) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done || !value.length || offset + value.length > bytes.byteLength) return false;
      for (let i = 0; i < value.length; i++) {
        if (value[i] !== bytes[offset + i]) return false;
      }
      offset += value.length;
    }
    return true;
  } finally {
    if (offset !== bytes.byteLength) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function compiledOutput(bytes, project, previous, signal) {
  signal.throwIfAborted();
  const blob = previous?.pdf;
  if (painted.has(blob) && bytes instanceof Uint8Array && blob.size === bytes.byteLength &&
      project.main === previous.project.main && project.title === previous.project.title &&
      project.engine === previous.project.engine) {
    try {
      const same = await matchesOutput(blob, bytes, signal);
      signal.throwIfAborted();
      if (same && painted.has(blob)) return blob;
    } catch {
      // A reader failure cannot invalidate the newly produced bytes.
      signal.throwIfAborted();
    }
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

// A glossary can add its own table-of-contents entries and PDF bookmarks.
// Seed the first pass from this draft only. MakeIndex still regenerates each
// file, and a changed or removed entry forces a clean pass before publication.
export function previousIndexes(indexes, supplied) {
  return Object.fromEntries(Object.entries(indexes || {}).filter(([path, data]) =>
    /\.(?:ind|gls|acr)$/i.test(path) && data instanceof Uint8Array && !Object.hasOwn(supplied, path)));
}

export function regeneratedIndexesMatch(previous, current) {
  return Object.entries(previous).every(([path, data]) => {
    const next = current?.[path];
    return next?.length === data.length && data.every((value, index) => value === next[index]);
  });
}
