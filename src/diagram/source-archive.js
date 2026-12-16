import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { sourceIssue } from './source-xml.js';

const MiB = 1024 * 1024;
export const drawingArchiveFileLimit = 56 * MiB;

function archiveParts(entries, signal) {
  const files = new Map();
  let expanded = 0;
  for (const entry of entries) {
    if (entry.directory) continue;
    if (files.has(entry.filename)) throw sourceIssue('archive');
    files.set(entry.filename, entry);
  }

  async function bytes(path, limit = 12 * MiB) {
    signal.throwIfAborted();
    const entry = files.get(path);
    if (!entry) throw sourceIssue('part');
    if (entry.encrypted) throw sourceIssue('lockedFile');
    const size = entry.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > limit || expanded + size > 64 * MiB) throw sourceIssue('size');
    expanded += size;
    const chunks = [];
    let received = 0;
    try {
      await entry.getData(new WritableStream({ write(chunk) {
        signal.throwIfAborted();
        received += chunk.byteLength;
        if (received > size || received > limit) throw sourceIssue('size');
        chunks.push(chunk);
      } }), { signal, checkCrc32: true, useWebWorkers: false });
    } catch (error) {
      signal.throwIfAborted();
      throw error.sourceIssue ? error : sourceIssue('archive');
    }
    if (received !== size) throw sourceIssue('archive');
    return new Blob(chunks);
  }
  return { bytes, has: (path) => files.has(path) };
}

export async function withDrawingArchive(file, signal, read) {
  signal.throwIfAborted();
  if (file.size > drawingArchiveFileLimit) throw sourceIssue('size');
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = [];
    try {
      for await (const entry of reader.getEntriesGenerator({ signal })) {
        if (entries.length >= 4096) throw sourceIssue('complex');
        entries.push(entry);
      }
    } catch (error) {
      signal.throwIfAborted();
      throw error.sourceIssue ? error : sourceIssue('archive');
    }
    return await read(archiveParts(entries, signal));
  } finally {
    await reader.close().catch(() => {});
  }
}
