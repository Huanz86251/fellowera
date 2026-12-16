import { createWorkerClient } from '../data/client.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';
import { terminalPdfFooter, terminalPdfTailLimit } from './terminal-pdf-footer.js';

const decoder = new TextDecoder('latin1');
const headerSearchLimit = 1024;
const crossReferenceHeader = /^(?:xref(?=[\0\t\n\f\r %])|\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj(?=[\0\t\n\f\r %<]))/u;

// Only diagnose rejected PDFs. A displaced PDF header can still be readable.
export async function invalidPdfKind(file) {
  if (!file.size) return 'empty';
  const prefix = String.fromCharCode(...new Uint8Array(await file.slice(0, headerSearchLimit).arrayBuffer()));
  if (prefix.startsWith('\x89PNG\r\n\x1a\n')) return 'PNG';
  if (prefix.startsWith('\xff\xd8\xff')) return 'JPEG';
  if (/^GIF8[79]a/u.test(prefix)) return 'GIF';
  if (/^RIFF....WEBP/su.test(prefix)) return 'WebP';
  if (/^(?:\xef\xbb\xbf)?\s*(?:<!doctype\s+html\b|<(?:html|head|body)\b)/iu.test(prefix)) return 'html';
  return null;
}

async function readDisplacedFooter(file) {
  const tailStart = Math.max(0, file.size - terminalPdfTailLimit);
  const tail = decoder.decode(await file.slice(tailStart).arrayBuffer());
  const footer = terminalPdfFooter(tail);
  if (!footer) return null;
  const { offset, marker } = footer;
  const terminal = tailStart + marker;
  if (offset >= terminal) return null;

  async function pointsToHeader(position) {
    if (position >= terminal) return false;
    const end = Math.min(terminal, position + 96);
    const prefix = position >= tailStart ? tail.slice(position - tailStart, end - tailStart) :
      decoder.decode(await file.slice(position, end).arrayBuffer());
    return crossReferenceHeader.test(prefix);
  }

  // A plausible header stays on the ordinary reader path. Candidates still require worker validation.
  if (await pointsToHeader(offset)) return null;
  const head = tailStart === 0 ? tail.slice(0, headerSearchLimit + 8) :
    decoder.decode(await file.slice(0, headerSearchLimit + 8).arrayBuffer());
  const origin = head.search(/%PDF-\d\.\d\b/u);
  if (origin < 0 || origin >= headerSearchLimit || origin > 0 && await pointsToHeader(offset + origin)) return null;
  return { offset, digits: footer.digits, digitsOffset: tailStart + footer.digitsOffset };
}

export async function recoverPdfOpeningCopy(file, signal) {
  try {
    signal.throwIfAborted();
    const footer = await readDisplacedFooter(file);
    signal.throwIfAborted();
    if (!footer) return null;
    const client = createWorkerClient(new Worker(new URL('./document-properties.worker.js', import.meta.url), { type: 'module' }));
    const close = () => client.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      const { offset, digits, digitsOffset } = footer;
      const { bytes } = await client.call('inspect', { file, recoverOpeningOffset: offset, engine: qpdfRuntimeUrl() });
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== file.size) return null;
      const suffix = bytes.subarray(-terminalPdfTailLimit);
      const restored = terminalPdfFooter(decoder.decode(suffix));
      if (!restored || restored.offset === offset || restored.digitsOffset + bytes.length - suffix.length !== digitsOffset ||
          restored.digits.length !== digits.length) return null;

      const { name, type, lastModified } = file;
      const repaired = new File([bytes], name, { type: type || 'application/pdf', lastModified });
      // The worker verified a change confined to this one decimal field. Share the immutable body.
      const original = new File([repaired.slice(0, digitsOffset), digits, repaired.slice(digitsOffset + digits.length)],
        name, { type, lastModified });
      return { file: repaired, original };
    } finally {
      signal.removeEventListener('abort', close);
      if (!signal.aborted) close();
    }
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
