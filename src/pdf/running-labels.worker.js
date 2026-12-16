import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';
import { inspectRunningLabelFile, prepareRunningLabelFile } from './running-label-file.js';

installPdfTaskWorker(async (action, payload) => {
  if (action === 'inspect') return inspectRunningLabelFile(payload.file, payload.original);
  if (action !== 'prepare') throw new Error('Unknown header and footer operation.');
  const signal = new AbortController().signal;
  const value = await prepareRunningLabelFile({ ...payload, signal });
  if (value.bytes && payload.settings?.affixes) value.sha256 = bytesToHex(sha256(value.bytes));
  return value;
});
