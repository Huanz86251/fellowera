import { createWorkerClient } from '../data/client.js';
import { protectedLayerCopyError } from './protected-copy-layers.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';

async function withPageTagWorker(signal, task, startupError) {
  signal.throwIfAborted();
  let worker;
  try {
    worker = createWorkerClient(new Worker(new URL('./tagged-pages.worker.js', import.meta.url), { type: 'module' }));
  } catch (error) {
    throw startupError?.() ?? error;
  }
  const dispose = () => worker.close();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const result = await task(worker);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

function transfer(worker, action, payload) {
  const buffers = [payload.bytes.buffer];
  if (payload.layerReceiver) buffers.push(payload.layerReceiver.buffer);
  return worker.call(action, payload, undefined, buffers);
}

export function runPageTagJob(action, payload, signal) {
  return withPageTagWorker(signal, (worker) => transfer(worker, action, payload));
}

export function joinOfficePdfs(files, signal, onEntry) {
  return withPageTagWorker(signal, (worker) => worker.call('join-converted', { files }, onEntry));
}

export function readPageSplitBookmarks(source, signal) {
  return withPageTagWorker(signal, (worker) => worker.call('split-bookmarks', { source }));
}

export function readPageAssemblySource(source, signal) {
  return withPageTagWorker(signal, (worker) => worker.call('scan-assembly', { source }));
}

export async function readPageInsertionRelations(sources, signal) {
  const eligible = sources.flatMap(({ file, numbers, total, encrypted, extractAllowed }, index) =>
    !encrypted && extractAllowed && numbers.length ? [{ file, numbers, total, index }] : []);
  return eligible.length ? withPageTagWorker(signal, (worker) => worker.call('scan-insertion-relations', { sources: eligible })) :
    { links: [], formResets: [] };
}

export function withPageExtraction(options, signal, task) {
  return withPageTagWorker(signal, async (worker) => {
    await worker.call('open-extraction', options);
    return task((bytes, indices) => transfer(worker, 'extract-open', { bytes, indices }));
  });
}

export function withProtectedLayerCopy(signal, input, task) {
  return withPageTagWorker(signal, async (worker) => {
    async function verified(job) {
      try { return await job; }
      catch (error) {
        signal.throwIfAborted();
        throw ['PageCopyLayerError', 'NotAllowedError'].includes(error.name) ? error : protectedLayerCopyError();
      }
    }
    const needed = await verified(worker.call('open-protected-layer-copy', { ...input, engine: qpdfRuntimeUrl() }));
    return task(needed ? (copy) => verified(transfer(worker, 'protected-layer-copy', copy)) : null);
  }, protectedLayerCopyError);
}

export function withProtectedPageExtraction(signal, task, source) {
  const unavailable = () => new DOMException('The extracted PDF layers could not be verified.', 'ExtractLayersError');
  return withPageTagWorker(signal, async (worker) => {
    async function verified(job) {
      try { return await job(); }
      catch (error) {
        signal.throwIfAborted();
        throw error.name === 'ExtractLayersError' ? error : unavailable();
      }
    }
    if (source) await verified(() => worker.call('open-protected-layer-source', { ...source, engine: qpdfRuntimeUrl() }));
    return task((bytes, navigation, indices) => verified(() => transfer(worker, 'extract-protected-copy', { bytes, navigation, indices })));
  }, unavailable);
}
