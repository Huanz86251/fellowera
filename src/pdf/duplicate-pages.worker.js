import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { repeatedPageGroups } from './duplicate-pages.js';
import { inspectRepeatedPages } from './duplicate-pages-file.js';
import { installPdfTaskWorker, readPdfCopyInput } from './pdf-copy-worker.js';

installPdfTaskWorker(async (action, payload) => {
  if (action === 'hash-raster') {
    const digest = globalThis.crypto?.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', payload)) : sha256(payload);
    return bytesToHex(digest);
  }
  if (action === 'group') return repeatedPageGroups(payload);
  if (action !== 'inspect') throw new Error('Unknown repeated page review operation.');
  const input = await readPdfCopyInput(payload);
  return input.status === 'ready' ? inspectRepeatedPages(input.bytes) : { status: input.status };
});
