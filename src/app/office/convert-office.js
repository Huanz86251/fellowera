import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { archives, officeRoot, parts } from './runtime.js';
import { balanceSlideTags } from './slide-tags.js';
import { createTransfer } from '../../shared/download-progress.js';
import { loadOfficeFonts, officeFontFiles } from './office-fonts.js';

const documentParts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
const MiB = 1024 * 1024;
const failure = (code) => Object.assign(new Error('Office conversion failed'), { code });

// Check the package before asking a user to download the runtime. The worker
// only receives the format and bytes. It never needs the original filename.
export async function officeFormat(file, signal) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!Object.hasOwn(documentParts, ext)) throw failure('format');
  if (file.size > 96 * MiB) throw failure('large');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (signature.join() === '208,207,17,224') throw failure('protected');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const names = new Set();
    let bytes = 0;
    for await (const entry of zip.getEntriesGenerator({ signal })) {
      if (entry.directory) continue;
      if (entry.encrypted) throw failure('protected');
      bytes += entry.uncompressedSize;
      if (!Number.isSafeInteger(bytes) || bytes > 384 * MiB || names.size >= 15000) throw failure('large');
      const name = entry.filename.toLowerCase();
      if (names.has(name) || name.endsWith('/vbaproject.bin')) throw failure('unsupported');
      names.add(name);
    }
    if (!names.has('[content_types].xml') || !names.has(documentParts[ext])) throw failure('unsupported');
    return ext;
  } finally { await zip.close(); }
}

async function runtimeBlob(archive, signal, transfer) {
  const blobs = [];
  for (const part of parts(archive)) {
    transfer.start(part.file);
    const response = await fetch(officeRoot + part.file, { signal, credentials: 'omit', mode: 'same-origin', redirect: 'error' });
    if (!response.ok || !response.body) throw failure('load');
    const stream = transfer.stream(part.file, response).pipeThrough(new DecompressionStream('gzip'), { signal });
    const blob = await new Response(stream).blob();
    if (blob.size !== part.length) throw failure('load');
    blobs.push(blob);
    transfer.finish(part.file);
  }
  return new Blob(blobs, { type: archive.mime });
}

function send(worker, message, transfer, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const finish = (result, value) => {
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      result(value);
    };
    const abort = () => finish(reject, signal.reason);
    const fail = () => finish(reject, failure(message.type === 'init' ? 'load' : 'unsupported'));
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.id !== message.id) return;
      if (data.type === 'error') fail();
      else if (data.type === 'ready' || data.type === 'result') finish(resolve, data.data);
    };
    worker.postMessage(message, transfer);
  });
}

export async function convertOffice({ file, signal, progress, archival = false }) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' ||
      typeof DecompressionStream === 'undefined') throw failure('isolation');
  const inputExt = await officeFormat(file, signal);
  const stop = new AbortController();
  const timeout = AbortSignal.timeout(240000);
  const active = AbortSignal.any([signal, stop.signal, timeout]);
  const urls = [];
  const local = blob => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  let worker;
  let loading = true;
  try {
    const files = archives.flatMap(parts).map(({ file, packed }) => ({ name: file, bytes: packed }));
    const transfer = createTransfer([...files, ...officeFontFiles], progress);
    const [wasm, data, fonts] = await Promise.all([
      ...archives.map(archive => runtimeBlob(archive, active, transfer)),
      loadOfficeFonts({ signal: active, transfer }),
    ]);
    active.throwIfAborted();
    progress?.({ phase: 'start' });
    const root = new URL(officeRoot, location.origin).href;
    worker = new Worker(root + 'browser.worker.global.js');
    await send(worker, {
      type: 'init', id: 1, fonts, sofficeJs: root + 'soffice.js', sofficeWorkerJs: root + 'soffice.worker.js',
      sofficeWasm: local(wasm), sofficeData: local(data),
    }, fonts.map(font => font.data.buffer), active);
    loading = false;
    progress?.({ phase: 'convert' });
    const inputData = new Uint8Array(await file.arrayBuffer());
    const result = await send(worker, {
      type: 'convert', id: 2, inputData, inputExt, outputFormat: 'pdf',
      filterOptions: JSON.stringify({
        ...(archival && { SelectPdfVersion: { type: 'long', value: '2' } }),
        ...(inputExt === 'pptx' && { UseTaggedPDF: { type: 'boolean', value: 'false' } }),
      }),
    }, [inputData.buffer], active);
    if (!(result instanceof Uint8Array) || new TextDecoder().decode(result.subarray(0, 5)) !== '%PDF-') {
      throw failure('unsupported');
    }
    worker.terminate();
    worker = null;
    const bytes = inputExt === 'pptx' && archival ? await balanceSlideTags(result, active) : result;
    active.throwIfAborted();
    return new Blob([bytes], { type: 'application/pdf' });
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw failure('timeout');
    if (loading) throw failure('load');
    throw error;
  } finally {
    stop.abort();
    worker?.terminate();
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
