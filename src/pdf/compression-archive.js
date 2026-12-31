import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';
import { caseFold } from '../shared/case-offset.js';
import { utf8Prefix } from '../shared/text-segments.js';

export const canKeepPdfOriginal = (status) => status === 'same' || status === 'encrypted' || status === 'signed';

export function portableFilePart(name, fallback = 'document') {
  const safe = name.normalize('NFC')
    .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029<>:"/\\|?*]/gu, '_').replace(/^[. ]+|[. ]+$/g, '');
  let base = utf8Prefix(safe, 192);
  if (/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(base)) base = '_' + base;
  return base || fallback;
}

export const pdfBase = (name) => portableFilePart(name.replace(/\.pdf$/i, ''));

export function pdfCompressionName(name, compressed) {
  return pdfBase(name) + (compressed ? '.compressed.pdf' : '.pdf');
}

export const pdfFilenameKey = name => caseFold(name.normalize('NFC')).normalize('NFC');

export function uniquePdfName(stem, used) {
  let name = stem + '.pdf';
  for (let suffix = 2; used.has(pdfFilenameKey(name)); suffix++) name = stem + ' (' + suffix + ').pdf';
  used.add(pdfFilenameKey(name));
  return name;
}

export function pdfBatchEntries(rows, includeOriginals) {
  const used = new Set();
  const files = [];
  for (const { file, outcome } of rows) {
    const compressed = outcome?.compressed;
    if (!compressed && (!includeOriginals || !canKeepPdfOriginal(outcome?.status))) continue;
    const stem = pdfCompressionName(file.name, Boolean(compressed)).slice(0, -4);
    files.push({ name: uniquePdfName(stem, used), blob: compressed ?? file });
  }
  return files;
}

export async function writePdfBatchZip(files, signal, onEntry) {
  signal.throwIfAborted();
  const target = new BlobWriter('application/zip');
  // Stored PDFs have no end marker for readers without a central directory.
  const writer = new ZipWriter(target, { level: 0, dataDescriptor: false, useWebWorkers: false });
  try {
    let added = 0;
    for await (const { name, blob } of files) {
      signal.throwIfAborted();
      await writer.add(name, new BlobReader(blob), { signal });
      onEntry?.(++added);
    }
    signal.throwIfAborted();
    return await writer.close();
  } catch (error) {
    await target.writable.abort(error).catch(() => {});
    throw error;
  }
}
