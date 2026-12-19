import { createWorkerClient } from '../data/client.js';
import { pageSelection } from './delivery.js';
import { recognitionRaster } from './engine.js';
import { openRecognition, recognitionAssets } from './ocr.js';
import { attachRevisionText, normalizeRevisionOcrText, normalizeRevisionText, orderRevisionPairs } from './revision-diff.js';
import { rasterChanges, revisionFingerprint, revisionRaster, samePageSize } from './revision-raster.js';

export const revisionPageLimit = 500;
const pageTextLimit = 20_000;
export const revisionPages = (input, total) => pageSelection(input.trim() || '1-', total, revisionPageLimit)?.sort((a, b) => a - b);

async function readText(reader, number, options, signal) {
  if (!options.text) return { number, text: '' };
  try {
    const content = await reader.text(number);
    signal.throwIfAborted();
    return { number, text: normalizeRevisionText(content.text.slice(0, pageTextLimit)),
      partial: content.truncated || content.text.length > pageTextLimit, sourceText: content.sourceText,
      annotations: options.ocr ? content.blocks.filter(({ kind }) => kind === 'annotation').map(({ text }) => text) : undefined };
  } catch {
    signal.throwIfAborted();
    return { number, text: '', textFailed: true };
  }
}

async function recognizePage(native, page, recognize, number, signal) {
  try {
    const result = await recognize(page, number);
    const wording = normalizeRevisionOcrText(result.text ?? '');
    if (!/[\p{L}\p{N}]/u.test(wording)) {
      return { ...native, ocr: { status: 'empty', fallback: Boolean(native.sourceText) } };
    }
    const text = [wording, ...(native.annotations ?? []).map(normalizeRevisionOcrText).filter((value) => !wording.includes(value))].join(' ');
    return { number, text: text.slice(0, pageTextLimit), partial: text.length > pageTextLimit || native.partial,
      ocr: { status: 'recognized', low: Number.isFinite(result.confidence) && result.confidence < 70 } };
  } catch {
    signal.throwIfAborted();
    return { ...native, ocr: { status: 'unavailable', fallback: Boolean(native.sourceText) } };
  }
}

async function scan(reader, pages, options, canvas, signal, progress, recognize) {
  const summaries = [];
  for (const number of pages) {
    signal.throwIfAborted();
    let page;
    let summary = await readText(reader, number, options, signal);
    const useOcr = recognize && (options.ocr.mode === 'all' || !summary.sourceText);
    try {
      page = await reader.page(number);
      if (useOcr) summary = await recognizePage(summary, page, recognize, number, signal);
      if (options.appearance) summary.visual = revisionFingerprint(await revisionRaster(page, canvas, signal));
    } catch {
      signal.throwIfAborted();
      if (useOcr && !summary.ocr) summary.ocr = { status: 'unavailable', fallback: Boolean(summary.sourceText) };
    }
    finally { page?.cleanup(); }
    const { number: pageNumber, text, partial, textFailed, sourceText, ocr, visual } = summary;
    summaries.push({ number: pageNumber, text, partial, textFailed, sourceText, ocr, visual });
    progress();
  }
  return summaries;
}

async function inspectAppearance(pair, earlier, revised, options, canvas, signal, a, b) {
  if (!options.appearance || !pair.earlier || !pair.revised) return pair;
  if (a && b && !samePageSize(a, b)) return { ...pair, appearance: { total: 1, resized: true, regions: [] } };
  if (a?.key && a.key === b?.key) return pair;
  let before;
  let after;
  try {
    before = await earlier.page(pair.earlier);
    after = await revised.page(pair.revised);
    const first = await revisionRaster(before, canvas, signal);
    const second = await revisionRaster(after, canvas, signal);
    return { ...pair, appearance: rasterChanges(first, second) };
  } catch {
    signal.throwIfAborted();
    return { ...pair, appearanceUnavailable: true };
  } finally {
    before?.cleanup();
    after?.cleanup();
  }
}

async function withRevisionAnalysis(signal, operation) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./revision.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  const canvas = document.createElement('canvas');
  canvas.getContext('2d', { willReadFrequently: true });
  try { return await operation(worker, canvas); }
  finally {
    worker.close();
    signal.removeEventListener('abort', stop);
    canvas.width = canvas.height = 0;
  }
}

export function comparePdfRevisions(earlier, revised, selection, options, signal, progress) {
  return withRevisionAnalysis(signal, async (worker, canvas) => {
    const total = selection.earlier.length + selection.revised.length;
    let read = 0;
    const onRead = () => {
      if (++read % 3 === 0 || read === total) progress({ stage: 'read', current: read, total });
    };
    let recognition;
    const forSide = (side) => options.text && options.ocr && (async (page, number) => {
      const reading = { stage: 'ocr', side, page: number, current: read, total };
      progress(reading);
      recognition ??= openRecognition(options.ocr.language, recognitionAssets(), signal,
        ocrLoad => progress({ ...reading, ocrLoad }));
      const engine = await recognition;
      const { blob } = await recognitionRaster(page, canvas, signal);
      return engine.read(await blob.arrayBuffer());
    });
    let before;
    let after;
    try {
      before = await scan(earlier, selection.earlier, options, canvas, signal, onRead, forSide('earlier'));
      after = await scan(revised, selection.revised, options, canvas, signal, onRead, forSide('revised'));
    } finally {
      if (recognition) await recognition.then((engine) => engine.close(), () => {});
    }
    const recognizedPages = (pages) => new Map(pages.filter(({ ocr }) => ocr)
      .map(({ number, text, partial, textFailed, ocr }) => [number, { number, text, partial, textFailed, ocr }]));
    const scans = options.ocr ? { earlier: recognizedPages(before), revised: recognizedPages(after) } : null;
    progress({ stage: 'align' });
    const { pairs, wording } = await worker.call('align', { earlier: before, revised: after, continuousText: options.continuousText });
    signal.throwIfAborted();
    if (!options.appearance) return { pairs: pairs.map((pair) => pair.noText ? { ...pair, noVisualCheck: true } : pair), scans, wording };
    const beforeByNumber = new Map(before.map((page) => [page.number, page.visual]));
    const afterByNumber = new Map(after.map((page) => [page.number, page.visual]));
    const result = [];
    for (const pair of pairs) {
      signal.throwIfAborted();
      result.push(await inspectAppearance(pair, earlier, revised, options, canvas, signal, beforeByNumber.get(pair.earlier), afterByNumber.get(pair.revised)));
      if (result.length % 3 === 0 || result.length === pairs.length) progress({ stage: 'appearance', current: result.length, total: pairs.length });
    }
    return { pairs: result, scans, wording };
  });
}

export function adjustRevisionPair({ pairs, scans }, replacement, earlier, revised, options, signal) {
  return withRevisionAnalysis(signal, async (worker, canvas) => {
    const remaining = [];
    const unpaired = (pair) => attachRevisionText(pair, scans?.earlier.get(pair.earlier), scans?.revised.get(pair.revised), !options.continuousText);
    for (const pair of pairs) {
      const before = pair.earlier && pair.earlier === replacement.earlier;
      const after = pair.revised && pair.revised === replacement.revised;
      if (!before && !after) remaining.push(pair);
      else if (before && !after && pair.revised) remaining.push(unpaired({ earlier: null, revised: pair.revised }));
      else if (after && !before && pair.earlier) remaining.push(unpaired({ earlier: pair.earlier, revised: null }));
    }
    let changed = unpaired(replacement);
    if (replacement.earlier && replacement.revised) {
      const a = scans?.earlier.get(replacement.earlier) ?? await readText(earlier, replacement.earlier, options, signal);
      const b = scans?.revised.get(replacement.revised) ?? await readText(revised, replacement.revised, options, signal);
      changed = await worker.call('text', { pair: { ...replacement, method: 'manual' }, earlier: a, revised: b, compareWording: !options.continuousText });
      changed = await inspectAppearance(changed, earlier, revised, options, canvas, signal);
      if (!options.appearance && changed.noText) changed.noVisualCheck = true;
    }
    signal.throwIfAborted();
    return orderRevisionPairs([...remaining, changed]);
  });
}
