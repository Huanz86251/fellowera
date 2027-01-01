import { utf8Prefix } from './text-segments.js';
import { recordToolSuccess } from './tool-success.js';
const downloadHandoffMs = 60_000;
// Leave room for browser-added suffixes under common 255-byte filename limits.
const maxSuggestedFilenameBytes = 240;

export async function readBlobBytes(blob, onProgress, signal) {
  signal?.throwIfAborted();
  if (!onProgress || typeof blob.stream !== 'function') {
    const result = await blob.arrayBuffer();
    signal?.throwIfAborted();
    onProgress?.(result.byteLength, blob.size);
    return result;
  }
  const bytes = new Uint8Array(blob.size);
  const reader = blob.stream().getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let read = 0;
  let reportedAt = performance.now();
  try {
    onProgress(0, bytes.length);
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      bytes.set(value, read);
      read += value.byteLength;
      const now = performance.now();
      if (read === bytes.length || now - reportedAt >= 75) {
        onProgress(read, bytes.length);
        reportedAt = now;
      }
    }
    if (read !== bytes.length) throw new Error('The file ended before its declared size.');
    return bytes.buffer;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export function cleanFilename(name) {
  return name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '');
}

export function withCleanFilename(file) {
  const name = cleanFilename(file.name);
  return name === file.name ? file : new File([file], name || 'document', { type: file.type, lastModified: file.lastModified });
}

export function fitSuggestedFilename(stem, suffix, fallbackSuffix = suffix) {
  stem = cleanFilename(stem);
  suffix = cleanFilename(suffix);
  fallbackSuffix = cleanFilename(fallbackSuffix);
  const name = stem + suffix;
  const encoder = new TextEncoder();
  if (encoder.encode(name).length <= maxSuggestedFilenameBytes) return name;

  const available = maxSuggestedFilenameBytes - encoder.encode(fallbackSuffix).length;
  const prefix = utf8Prefix(stem.normalize('NFC'), available);
  return (prefix || utf8Prefix('document', available)) + fallbackSuffix;
}

// Preserve existing document names up to the filesystem limit. When a new
// suffix pushes a copy over it, shorten the stem and leave download headroom.
export function documentCopyFilename(original, suffix) {
  const stem = cleanFilename(original).replace(/\.[^.]+$/u, '');
  const name = stem + cleanFilename(suffix);
  return new TextEncoder().encode(name).length <= 255 ? name : fitSuggestedFilename(stem, suffix);
}

export function canvasPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The image could not be encoded as PNG.'));
    }, 'image/png');
  });
}

// Some downloads come directly from a project title or an archive entry.
// Keep short compound extensions such as .evidence.review.zip intact.
function downloadName(raw) {
  const name = cleanFilename(raw);
  if (new TextEncoder().encode(name).length <= 255) return name;
  const suffix = /(?:\.[\p{L}\p{N}-]{1,16}){1,3}$/u.exec(name)?.[0] ?? '';
  return fitSuggestedFilename(name.slice(0, name.length - suffix.length), suffix);
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = downloadName(name);
  try {
    document.body.append(anchor);
    anchor.click();
    recordToolSuccess();
  } finally {
    anchor.remove();
    // The browser can open the URL after the click or after the workspace closes.
    setTimeout(() => URL.revokeObjectURL(url), downloadHandoffMs);
  }
}

export async function writeBlobToFile(file, blob, signal, onProgress, onBeforeClose) {
  signal?.throwIfAborted();
  const output = await file.createWritable();
  const writer = output.getWriter();
  let written = 0;
  try {
    await blob.stream().pipeTo(new WritableStream({
      async write(chunk) {
        const length = chunk.byteLength;
        if (written + length > blob.size) throw new Error('The file exceeded its declared size.');
        await writer.write(chunk);
        written += length;
        if (!signal?.aborted) onProgress?.(written, blob.size);
      },
      close() {
        // pipeTo can queue this close before the final write settles. Check again
        // before committing a staged file over the user's existing copy.
        signal?.throwIfAborted();
        if (written !== blob.size) throw new Error('The file ended before its declared size.');
        onBeforeClose?.();
        return writer.close();
      },
      abort: (reason) => writer.abort(reason),
    }), { signal });
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  } finally { writer.releaseLock(); }
  recordToolSuccess();
}

export async function saveCopy(name, size, getBlob, signal, writeSelectedFile = writeBlobToFile) {
  name = downloadName(name);
  let handle;
  if (size > 128 * 1024 * 1024 && typeof window.showSaveFilePicker === 'function') {
    try { handle = await window.showSaveFilePicker({ suggestedName: name }); }
    catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
  }
  signal?.throwIfAborted();
  const blob = await getBlob();
  signal?.throwIfAborted();
  if (handle) {
    await writeSelectedFile(handle, blob, signal);
    return 'written';
  }
  downloadBlob(blob, name);
  // Browser-managed downloads can still be dismissed or blocked after the click.
  return 'requested';
}

// One tab shares a clipboard across all its controls. A late denial must
// never start another write after a different text or image copy.
let latestClipboardWrite;

export function beginClipboardWrite() {
  const id = Symbol();
  latestClipboardWrite = id;
  return () => latestClipboardWrite === id;
}

export async function copyText(text, { allowFallback, exactText = false, isLatest = beginClipboardWrite() } = {}) {
  function checkCurrent() {
    if (!isLatest() || (allowFallback && !allowFallback())) throw new DOMException('Copy canceled.', 'AbortError');
  }
  // A native copy or cut in any field supersedes this write. Stop listening
  // before our own selection fallback dispatches its copy event.
  const target = globalThis.document;
  const capture = { capture: true };
  const supersede = () => { if (isLatest()) latestClipboardWrite = undefined; };
  target?.addEventListener?.('copy', supersede, capture);
  target?.addEventListener?.('cut', supersede, capture);
  try {
    if (typeof text === 'function') {
      const ready = Promise.resolve().then(text).then(value => {
        checkCurrent();
        return value;
      });
      if (canWriteClipboardItem()) {
        // A Blob can be decoded as UTF-8 and lose the original leading BOM.
        const plain = ready.then((value) => typeof value === 'string' && value.startsWith('\uFEFF') ?
          value : new Blob([value], { type: 'text/plain' }));
        try {
          // Submit during the copy gesture while the worker prepares the selection.
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': plain })]);
          return;
        } catch { await plain.catch(() => {}); }
      }
      text = await ready;
      // write() may have failed after ready resolved and the selection changed.
      checkCurrent();
    } else if (exactText) checkCurrent();
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return; } catch { /* Use selection fallback below. */ }
    }
  } finally {
    target?.removeEventListener?.('copy', supersede, capture);
    target?.removeEventListener?.('cut', supersede, capture);
  }
  checkCurrent();
  const focus = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  if (exactText && field.value !== text) throw new Error('Clipboard access is unavailable in this browser.');
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
  (document.querySelector('dialog[open]') ?? document.body).append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable in this browser.');
  } finally {
    field.remove();
    focus?.focus?.();
  }
}

function canWriteClipboardItem() {
  return typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function';
}

export const canCopyPng = canWriteClipboardItem;

export async function copyPng(getBlob) {
  beginClipboardWrite();
  const png = Promise.resolve().then(getBlob);
  try {
    // Submit the promised image during the gesture, before rendering or loading fonts.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (error) {
    await png;
    throw error;
  }
}

export async function isPdf(file) {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return true;
  const header = new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer());
  return /(?:^|[\r\n])%PDF-\d\.\d(?:[\r\n]|$)/.test(header);
}
