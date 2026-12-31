import { previewPrefix } from '../shared/text-segments.js';
import { createTransfer } from '../shared/download-progress.js';
import { ocrSelection } from './ocr-languages.js';
import { ocrDecodedBytes, ocrModelBytes } from './ocr-model-sizes.js';

export const recognitionAssets = (base = document.baseURI) => new URL('engines/ocr/', base).href;
export const recognitionRasterLimits = Object.freeze({ pixels: 6_000_000, edge: 4096 });
export const recognitionPreviewLimit = 2500;
export function recognitionPreview(text) {
  return { preview: previewPrefix(text, recognitionPreviewLimit), truncated: text.length > recognitionPreviewLimit };
}

const recognizedCjkCharacters = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー，。；：！？、（）「」《》]`;
// OCR can emit each glyph or syllable as a word. Restrict joining to
// neighbours in the same writing system, never a script or field change.
const compactScripts = [recognizedCjkCharacters, ...['Hangul', 'Thai', 'Khmer', 'Lao', 'Myanmar'].map(
  (name) => String.raw`\p{Script_Extensions=${name}}`)];
export const recognizedCjkSpacing = (separator) => compactScripts
  .map((script) => `(?<=${script})${separator}(?=${script})`).join('|');
const compactLetter = new RegExp(compactScripts.join('|'), 'u');
export const usesCompactSpacing = (text) => compactLetter.test(text);
const searchSpace = new RegExp(recognizedCjkSpacing(' '), 'gu');
export const removeSearchSpacing = (text) => text.replace(searchSpace, '');
// Korean words and Thai phrases can contain intentional separators in
// Tesseract's plain-text output. Preserve them outside the search index.
const recognizedCjkSpace = new RegExp(`(?<=${recognizedCjkCharacters}) (?=${recognizedCjkCharacters})`, 'gu');
export const removeRecognizedCjkSpacing = (text) => text.replace(recognizedCjkSpace, '');

export function scanOcrBox(bounds, area, scale) {
  if (!bounds) return undefined;
  const { x0, y0, x1, y1 } = bounds;
  if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return undefined;
  return { x: area.x + x0 / scale, y: area.y + y0 / scale, width: (x1 - x0) / scale, height: (y1 - y0) / scale };
}

export function scanWords(blocks, area, scale, inspect) {
  const runs = [];
  let lineNumber = 0;
  for (const block of blocks ?? []) for (const paragraph of block.paragraphs ?? []) for (const line of paragraph.lines ?? []) {
    const lineHeight = line.rowAttributes?.rowHeight / scale;
    for (const word of line.words ?? []) {
      const text = word.text?.trim();
      const box = text && scanOcrBox(word.bbox, area, scale);
      if (!box) continue;
      const run = { ...box, text, confidence: word.confidence,
        baseline: (line.baseline?.y1 ?? word.bbox.y1) / scale + area.y, line: lineNumber,
        ...(Number.isFinite(lineHeight) && lineHeight > 0 && { lineHeight }) };
      inspect?.(run, word);
      runs.push(run);
    }
    lineNumber++;
  }
  return runs;
}

// Fetch the selected compressed models alongside worker initialization.
// The versioned cache contains model data only. Browsers that do not
// expose Cache Storage still use the same local model request.
async function recognitionModel({ code, name, bytes }, assets, signal, transfer, sessionModels) {
  const url = new URL(name, assets).href;
  // A restarted tilt detector can reuse this batch's model even without Cache Storage.
  const saved = sessionModels?.get(url);
  if (saved) return { code, data: saved, cached: true, url };
  let cache;
  let cached;
  try {
    cache = await globalThis.caches?.open('fellowera-ocr-4.0.0-best-int-v1');
    cached = await cache?.match(url);
  } catch { /* Storage can be unavailable in private browsing. */ }
  signal.throwIfAborted();
  async function read(response, fromCache) {
    if (!response.ok || !response.body) throw new Error('The recognition language could not load.');
    const stream = transfer.stream(name, response, fromCache);
    const data = new Uint8Array(await new Response(stream).arrayBuffer());
    signal.throwIfAborted();
    // A cached response can hold the original gzip file or its HTTP-decoded body.
    const expected = data[0] === 0x1f && data[1] === 0x8b ? bytes : ocrDecodedBytes[code];
    if (data.length !== expected) throw new Error('The recognition language is incomplete.');
    return data;
  }
  let data;
  if (cached) {
    try { data = await read(cached, true); }
    catch {
      // Cache.match can succeed even when reading the body later fails.
      signal.throwIfAborted();
      await cache.delete(url).catch(() => {});
      signal.throwIfAborted();
      cached = undefined;
    }
  }
  if (!data) {
    transfer.start(name);
    data = await read(await fetch(url, { signal }), false);
  }
  transfer.finish(name);
  return { code, data, cache, url, cached: Boolean(cached) };
}

// Tesseract.js 7 worker protocol. Owning the worker from its first message
// makes it possible to cancel during model download as well as recognition.
export async function openRecognition(language, assets, signal, onLoad = () => {}, sessionModels) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('worker.min.js', assets));
  const codes = ocrSelection(language);
  const langs = codes.join('+');
  const loading = new AbortController();
  let waiting;
  let id = 0;
  let closed = false;
  let english;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    loading.abort();
    worker.terminate();
    english?.then((engine) => engine.close(), () => {});
    waiting?.reject(signal.reason ?? new DOMException('Recognition cancelled.', 'AbortError'));
    waiting = undefined;
  };
  signal.addEventListener('abort', close, { once: true });
  worker.onmessage = ({ data }) => {
    if (!waiting || data.jobId !== waiting.jobId) return;
    if (data.status === 'progress') { waiting.progress?.(data.data); return; }
    const task = waiting;
    waiting = undefined;
    if (data.status === 'reject') task.reject(new Error(String(data.data)));
    if (data.status === 'resolve') task.resolve(data.data);
  };
  const fail = (error) => {
    waiting?.reject(error);
    waiting = undefined;
    close();
  };
  worker.onerror = (event) => fail(new Error(event.message || 'The recognition worker could not load.'));
  worker.onmessageerror = () => fail(new Error('The browser could not receive the recognition result.'));
  function run(action, payload, transfer = [], progress) {
    signal.throwIfAborted();
    if (closed || waiting) throw new Error('The recognition worker is unavailable.');
    return new Promise((resolve, reject) => {
      const jobId = String(++id);
      waiting = { jobId, resolve, reject, progress };
      try { worker.postMessage({ workerId: 'strata-ocr', jobId, action, payload }, transfer); }
      catch (error) { fail(error); }
    });
  }
  let models;
  try {
    // The worker selects its own SIMD build in parallel. Its startup is
    // indeterminate. Only count bytes read from the selected language files.
    const files = codes.map(code => ({ code, name: code + '.traineddata.gz', bytes: ocrModelBytes[code] }));
    const report = update => { if (!closed) onLoad(update); };
    const transfer = createTransfer(files, report);
    [models] = await Promise.all([
      Promise.all(files.map(file => recognitionModel(file, assets, loading.signal, transfer, sessionModels))).then(result => {
        report({ phase: 'start' });
        return result;
      }),
      run('load', { options: { lstmOnly: true, corePath: assets, logging: false } }),
    ]);
    const packages = models.map(({ code, data }) => ({ code, data }));
    await run('loadLanguage', { langs: packages, options: { cacheMethod: 'none', gzip: true, lstmOnly: true } });
    await run('initialize', { langs, oem: 1, config: {} });
    for (const { cache, cached, url, data } of models) {
      sessionModels?.set(url, data);
      if (cache && !cached) void cache.put(url, new Response(data)).catch(() => {});
    }
  } catch (error) {
    close();
    if (!signal.aborted) for (const { cache, cached, url } of models ?? []) {
      if (cache && cached) void cache.delete(url).catch(() => {});
    }
    throw error;
  } finally {
    if (!signal.aborted) onLoad(null);
  }
  async function read(image, { output = { text: true }, options = {}, progress } = {}) {
    // Automatic segmentation can omit isolated Arabic lines. Preserve
    // explicit region modes when the caller has already located a cell.
    const mode = options.tessedit_pageseg_mode ?? '3';
    if (mode === '3' && langs === 'ara') options = { ...options, tessedit_pageseg_mode: '6' };
    if ((mode === '3' || mode === '6') && langs === 'jpn_vert') options = { ...options, tessedit_pageseg_mode: '5' };
    const result = await run('recognize', { image: new Uint8Array(image), options, output }, [image], progress);
    signal.throwIfAborted();
    return result;
  }
  return {
    close,
    read,
    language: langs,
    async readEnglish(image, options) {
      signal.throwIfAborted();
      if (closed) throw new Error('The recognition worker is unavailable.');
      if (langs === 'eng') return read(image, options);
      english ??= openRecognition('eng', assets, signal, onLoad);
      return (await english).read(image, options);
    },
  };
}

export async function recognizeImage(image, language, assets, onProgress, signal) {
  const recognition = await openRecognition(language, assets, signal, ocrLoad => onProgress?.({ status: 'preparing', ocrLoad }));
  try { return (await recognition.read(image, { progress: onProgress })).text.trim(); }
  finally { recognition.close(); }
}

export async function recognizeTextLayer(recognition, blob, { blocks = false, segmentation = '3', progress } = {}) {
  const result = await recognition.read(await blob.arrayBuffer(), {
    output: { pdf: true, text: true, blocks },
    options: { pdfTextOnly: true, tessedit_pageseg_mode: segmentation },
    progress,
  });
  return { ...result, text: removeRecognizedCjkSpacing(result.text.trim()) };
}
