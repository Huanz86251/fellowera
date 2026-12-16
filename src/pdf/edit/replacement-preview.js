import { reusablePdfProcessor } from '../pdf-task-client.js';
import { makeTextEditWorker } from './replacement-client.js';
import { editBytes } from './session.js';

// The glyph reader deliberately has its own worker, since it owns an open document.
const processors = reusablePdfProcessor(makeTextEditWorker);
const newProcessor = () => processors.acquire('The original text processor stopped.');

// Warm up while typing. A completed preview can reuse the same runtime.
export function warmReplacementProcessor() {
  let worker;
  try { worker = newProcessor(); } catch { return; }
  function take() {
    clearTimeout(timeout);
    const prepared = worker;
    worker = null;
    return prepared;
  }
  const close = () => take()?.close();
  const timeout = setTimeout(close, 20_000);
  worker.call('prepare-runtime').catch(close);
  return { take, close };
}

export async function prepareReplacementPreview({ choice, source, encrypted, loadSource, finish, takeWorker }, signal) {
  if (encrypted || source.password) return { status: 'encrypted' };
  signal.throwIfAborted();
  const worker = takeWorker?.() ?? newProcessor();
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const original = await loadSource(signal);
    signal.throwIfAborted();
    if (original.size > editBytes) throw new Error('Original text editing supports PDFs up to 128 MiB.');
    const bytes = await original.arrayBuffer();
    signal.throwIfAborted();
    const result = await worker.call('replace', { bytes, choice, replacement: choice.replacement, base: document.baseURI,
      ...(original !== source.file && { original: source.file }) }, undefined, [bytes]);
    signal.throwIfAborted();
    if (result.status !== 'ready') return { status: result.status };
    const final = finish ? await finish(result.bytes, signal) : result;
    signal.throwIfAborted();
    return { status: 'ready', candidate: { original, copy: new Blob([final.bytes], { type: 'application/pdf' }),
      reduced: result.reduced, sizes: result.sizes, selected: final.selected, count: result.count, size: result.size,
      substituted: result.substituted, region: result.region, readingOrder: result.readingOrder, tagged: result.tagged,
      typefaces: result.typefaces, formatting: result.formatting, retainedEvidence: final.retainedEvidence } };
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
