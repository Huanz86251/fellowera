const dateFormat = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u;

export function webEvidenceUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    // The saved address is read back by the capture importer and PDF archive.
    // UTF-8 percent encoding can expand a short input beyond both limits.
    return url.href.length <= 2048 ? url.href : null;
  } catch { return null; }
}

// A datetime-local field has no offset and may omit zero seconds.
export function localCaptureTime(date) {
  const pad = value => String(value).padStart(2, '0');
  const day = [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())];
  return day.join('-') + 'T' + [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(':');
}

export function captureInstant(value, openedAt) {
  const stamp = value.length === 16 ? value + ':00' : value;
  // A repeated hour can represent two instants. Keep the one that opened the form.
  if (stamp === localCaptureTime(openedAt)) {
    return new Date(openedAt.getTime() - openedAt.getMilliseconds()).toISOString();
  }
  const date = new Date(stamp);
  // Date silently advances nonexistent local times across a daylight-saving gap.
  if (localCaptureTime(date) !== stamp) throw new Error('Check the local access time.');
  return date.toISOString();
}

function captureTime(stamp) {
  if (typeof stamp !== 'string' || !dateFormat.test(stamp)) return NaN;
  // Date.parse can roll February 30 into March. Check the written day
  // separately because applying the offset may legitimately change it.
  const day = stamp.slice(0, 10);
  const midnight = Date.parse(day);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN;
  // Applying an offset can also move UTC outside the four-digit year format.
  const time = Date.parse(stamp);
  const year = new Date(time).getUTCFullYear();
  return year >= 0 && year <= 9999 ? time : NaN;
}

export function readWebCapture(value) {
  const url = webEvidenceUrl(value?.url);
  const time = captureTime(value?.accessedAt);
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
