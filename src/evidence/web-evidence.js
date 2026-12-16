const dateFormat = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u;

export function webEvidenceUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

export function readWebCapture(value) {
  const url = webEvidenceUrl(value?.url);
  const stamp = value?.accessedAt;
  const time = typeof stamp === 'string' && dateFormat.test(stamp) ? Date.parse(stamp) : NaN;
  const title = value?.title;
  const excerpt = value?.excerpt;
  const variant = value?.variant ?? '';
  const reader = value?.reader ?? '';
  if (value?.version !== 1 || value.kind !== 'web' || !url || !Number.isFinite(time) ||
    typeof title !== 'string' || !title.trim() || title.length > 240 ||
    typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 4000 ||
    typeof variant !== 'string' || variant.length > 200 || typeof reader !== 'string' || reader.length > 120) {
    throw new Error('Choose a capture with a web address, access time, title, and retrieved excerpt.');
  }
  return { version: 1, kind: 'web', url, accessedAt: new Date(time).toISOString(), title: title.trim(),
    excerpt: excerpt.trim(), variant: variant.trim(), reader: reader.trim() };
}

export async function loadWebCapture(file) {
  if (file.size > 64 * 1024) throw new Error('Choose a web capture up to 64 KiB.');
  return readWebCapture(JSON.parse(await file.text()));
}
