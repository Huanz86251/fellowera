import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { createWorkerClient } from '../data/client.js';
import { duplicateCandidates } from './duplicate-pages.js';
import { rasterChanges, revisionFingerprint, revisionRaster } from './revision-raster.js';
import { renderedImageAreas } from './viewport.js';

export const makeDuplicatePageWorker = () => new Worker(new URL('./duplicate-pages.worker.js', import.meta.url), { type: 'module' });
export const repeatedScanStopped = 'Repeated page scanning stopped.';

const textLimit = 200_000;
const itemLimit = 40_000;
async function visitPageText(page, signal, visit, limit = textLimit) {
  const stream = page.streamTextContent({ disableNormalization: true }).getReader();
  const stop = () => { void stream.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  let length = 0, count = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await stream.read();
      signal.throwIfAborted();
      if (done) return true;
      for (const item of value.items) {
        if (++count > itemLimit) return false;
        visit(item, limit - length);
        length += item.str.length + 1;
        if (length > limit) return false;
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    stream.releaseLock();
  }
}

async function pageTextKey(page, signal) {
  const hash = sha256.create();
  const complete = await visitPageText(page, signal, ({ str, dir, hasEOL }, remaining) => {
    if (str.length < remaining) hash.update(utf8ToBytes(JSON.stringify([str, dir, hasEOL])));
  });
  return complete ? bytesToHex(hash.digest()) : null;
}

export async function copyTextExcerpt(reader, number, signal) {
  const page = await reader.page(number);
  const chunks = [];
  try {
    const complete = await visitPageText(page, signal, ({ str, hasEOL }, remaining) => {
      if (remaining > 0) chunks.push((str + (hasEOL ? '\n' : ' ')).slice(0, remaining));
    }, 4000);
    return { text: chunks.join('').trim(), truncated: !complete };
  } finally { page.cleanup(); }
}

function coversPage(page) {
  const view = page.getViewport({ scale: 1 });
  return renderedImageAreas(page.imageCoordinates, view, 1)
    .some((image) => image.width >= view.width * .84 && image.height >= view.height * .84);
}

async function measurePage(reader, row, canvas, signal) {
  if (!row.geometry || row.protection === 'unreadable') return { ...row, failed: true };
  let page;
  try {
    page = await reader.page(row.page);
    const textKey = await pageTextKey(page, signal);
    if (!textKey) return { ...row, failed: true };
    const raster = await revisionRaster(page, canvas, signal, { edge: 620, recordImages: true });
    return { ...row, textKey, visual: revisionFingerprint(raster), scan: coversPage(page) };
  } catch {
    signal.throwIfAborted();
    return { ...row, failed: true };
  } finally { page?.cleanup(); }
}

async function checkCandidate(reader, row, worker, canvas, signal) {
  let page, image;
  try {
    page = await reader.page(row.page);
    ({ image } = await revisionRaster(page, canvas, signal, { edge: 1920 }));
  } catch {
    signal.throwIfAborted();
    return { ...row, failed: true };
  } finally { page?.cleanup(); }
  const bytes = new Uint8Array(image.data.buffer);
  const digest = await worker.call('hash-raster', bytes, undefined, [bytes.buffer]);
  return { ...row, confirmed: image.width + ':' + image.height + ':' + digest };
}

export async function scanRepeatedPages(reader, rows, cache, signal, progress) {
  signal.throwIfAborted();
  const worker = createWorkerClient(makeDuplicatePageWorker(), repeatedScanStopped);
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  const canvas = document.createElement('canvas');
  canvas.getContext('2d', { willReadFrequently: true });
  try {
    progress({ stage: 'reading', current: cache.size, total: rows.length });
    for (const row of rows) {
      signal.throwIfAborted();
      if (cache.has(row.page)) continue;
      cache.set(row.page, await measurePage(reader, row, canvas, signal));
      progress({ stage: 'reading', current: cache.size, total: rows.length });
    }
    const candidates = duplicateCandidates([...cache.values()]);
    let confirmed = candidates.filter((row) => row.confirmed || row.failed).length;
    progress({ stage: 'confirming', current: confirmed, total: candidates.length });
    for (const row of candidates) {
      signal.throwIfAborted();
      if (row.confirmed || row.failed) continue;
      cache.set(row.page, await checkCandidate(reader, row, worker, canvas, signal));
      progress({ stage: 'confirming', current: ++confirmed, total: candidates.length });
    }
    signal.throwIfAborted();
    return await worker.call('group', [...cache.values()]);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    canvas.width = canvas.height = 0;
  }
}

export async function compareRepeatedScan(reader, first, second, signal) {
  const canvas = document.createElement('canvas');
  canvas.getContext('2d', { willReadFrequently: true });
  const read = async (number) => {
    const page = await reader.page(number);
    try { return await revisionRaster(page, canvas, signal); }
    finally { page.cleanup(); }
  };
  try {
    const left = await read(first);
    return rasterChanges(left, await read(second));
  } finally { canvas.width = canvas.height = 0; }
}
