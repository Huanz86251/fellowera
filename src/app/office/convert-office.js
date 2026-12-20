import { inspectOffice, officeLanguage } from './office-input.js';
import { archives, officeRoot, parts } from './runtime.js';
import { finalizeOfficePdf } from './slide-tags.js';
import { createTransfer } from '../../shared/download-progress.js';
import { loadOfficeFonts, officeFontFiles } from './office-fonts.js';

export { officeFormat } from './office-input.js';
const failure = (code) => Object.assign(new Error('Office conversion failed'), { code });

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

async function loadRuntime(signal, progress) {
  const files = archives.flatMap(parts).map(({ file, packed }) => ({ name: file, bytes: packed }));
  const transfer = createTransfer([...files, ...officeFontFiles], progress);
  return Promise.all([
    ...archives.map(archive => runtimeBlob(archive, signal, transfer)),
    loadOfficeFonts({ signal, transfer }),
  ]);
}

export async function convertOffice({ file, signal, progress, archival = false, confirmDownload, batch,
    singlePageSheets = false, includeNotes = false, pageRange = '', locale = 'en' }) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' ||
      typeof DecompressionStream === 'undefined') throw failure('isolation');
  const { ext: inputExt, language, slides } = await inspectOffice(file, signal);
  const presentation = inputExt === 'pptx' || inputExt === 'odp';
  const workbook = inputExt === 'xlsx' || inputExt === 'ods';
  if (presentation && pageRange) {
    pageRange = pageRange.trim().replace(/\s*([,-])\s*/g, '$1');
    for (const part of pageRange.split(',')) {
      if (!/^[1-9]\d{0,5}(?:-[1-9]\d{0,5})?$/.test(part)) throw failure('range');
      const [first, last = first] = part.split('-').map(Number);
      if (first > last || last > slides) throw failure('range');
    }
  }
  signal.throwIfAborted();
  await confirmDownload?.();
  signal.throwIfAborted();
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
    // Share only the immutable runtime and fonts within this batch. Each
    // document still runs in a fresh worker without access to prior files.
    const assets = batch?.assets ?? await loadRuntime(active, progress);
    if (batch) batch.assets = assets;
    const [wasm, data, fonts] = assets;
    active.throwIfAborted();
    progress?.({ phase: 'start' });
    const root = new URL(officeRoot, location.origin).href;
    worker = new Worker(root + 'browser.worker.global.js');
    await send(worker, {
      type: 'init', id: 1, fonts, sofficeJs: root + 'soffice.js', sofficeWorkerJs: root + 'soffice.worker.js',
      sofficeWasm: local(wasm), sofficeData: local(data),
    }, batch ? [] : fonts.map(font => font.data.buffer), active);
    loading = false;
    progress?.({ phase: 'convert' });
    const inputData = new Uint8Array(await file.arrayBuffer());
    const result = await send(worker, {
      type: 'convert', id: 2, inputData, inputExt, outputFormat: 'pdf',
      filterOptions: JSON.stringify({
        ...(archival && { SelectPdfVersion: { type: 'long', value: '2' } }),
        ...(presentation && { UseTaggedPDF: { type: 'boolean', value: 'false' } }),
        ...(workbook && singlePageSheets && { SinglePageSheets: { type: 'boolean', value: 'true' } }),
        ...(presentation && includeNotes && { ExportNotesPages: { type: 'boolean', value: 'true' } }),
        ...(presentation && pageRange && { PageRange: { type: 'string', value: pageRange } }),
      }),
    }, [inputData.buffer], active);
    if (!(result instanceof Uint8Array) || new TextDecoder().decode(result.subarray(0, 5)) !== '%PDF-') {
      throw failure('unsupported');
    }
    worker.terminate();
    worker = null;
    const bytes = await finalizeOfficePdf(result, active, {
      language: language ?? officeLanguage(locale) ?? 'en', repairSlides: presentation && archival,
      slideBookmarks: presentation && !includeNotes && !archival,
    });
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
