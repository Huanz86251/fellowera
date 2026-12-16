import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createWorkbookClient } from '../spreadsheet/client.js';
import { address } from '../spreadsheet/cells.js';
import { evidenceDocumentId } from './evidence-archive.js';

export { evidenceDocumentId };

const chunkSize = 2 * 1024 * 1024;

export async function sourceDigest(file, signal) {
  const hash = sha256.create();
  try {
    for (let start = 0; start < file.size; start += chunkSize) {
      signal.throwIfAborted();
      const bytes = await file.slice(start, start + chunkSize).arrayBuffer();
      hash.update(new Uint8Array(bytes));
    }
    signal.throwIfAborted();
    return bytesToHex(hash.digest());
  } finally {
    hash.destroy();
  }
}

export async function openEvidenceWorkbook(file, signal) {
  signal.throwIfAborted();
  const client = createWorkbookClient();
  const close = () => client.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const info = await client.call('open', { file });
    signal.throwIfAborted();
    return { client, info, close() { signal.removeEventListener('abort', close); close(); },
      documentId: evidenceDocumentId(), file };
  } catch (error) {
    signal.removeEventListener('abort', close);
    close();
    throw error;
  }
}

export async function readEvidenceTable(source, range, signal, { header = true, sheet = source.info.index } = {}) {
  signal.throwIfAborted();
  const info = source.close ? await source.client.call('sheet', { index: sheet }) : source.info;
  signal.throwIfAborted();
  const data = await source.client.call('readTable', {
    range, sheet, dataRevision: info.dataRevision, header, detailed: true,
  });
  const digest = source.digest ?? await sourceDigest(data.file, signal);
  const revision = 'sha256:' + digest + (data.dataRevision ? '@' + source.documentId + ':' + data.dataRevision : '');
  return {
    id: source.id, documentId: source.documentId, revision,
    name: data.file.name, sheet: data.sheet, range, header,
    left: data.left, rows: data.rows,
    view: { info, dataRevision: data.dataRevision, file: data.dataRevision ? null : data.file },
    digest,
  };
}

export function defaultEvidenceRange(info) {
  const height = Math.min(121, info.height);
  const width = Math.min(128, info.width);
  return 'A1:' + address(height - 1, width - 1);
}
