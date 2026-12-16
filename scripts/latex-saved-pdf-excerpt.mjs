import { createHash } from 'node:crypto';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  isSavedPdfExcerptQuote, maxSavedPdfEvidenceBytes, maxSavedPdfEvidencePage, savedPdfExcerptSource,
} from '../src/latex/savedPdfEvidence.js';
import { admitSavedPdfContainer } from './latex-saved-pdf-container.mjs';

const maxReaders = 2;
const maxWorkMs = 5_000;
const maxTextUnits = 64 * 1024;
const maxItems = 4_096;
const maxOps = 16_384;
const maxPagePoints = 4_096;
const texLayout = /[ \n]/gu;
const pointTolerance = 0.02;
const jobType = 'saved-pdf-excerpt';
let activeReaders = 0;

const errors = {
  input: 'Choose a valid saved PDF page and exact quote.',
  size: 'The saved PDF exceeds the excerpt processing limits.',
  unavailable: 'The saved PDF quote could not be verified.',
  busy: 'The saved PDF excerpt reader is busy.',
};

function fail(reason) {
  throw Object.assign(new Error(errors[reason]), { code: 'pdf-excerpt-' + reason });
}

function checkBounds(item, view, layoutSpace) {
  if (item.transform?.length !== 6 || !item.transform.every(Number.isFinite)) fail('unavailable');
  const [scale, shearY, shearX, rise, x, y] = item.transform;
  const { width, height } = item;
  if (scale <= 0 || rise <= 0 || shearY || shearX || !Number.isFinite(width) || width <= 0 ||
      !Number.isFinite(height) || height < 0 || (height === 0 && (!layoutSpace || width > scale / 2)) ||
      height > 128 || x - height / 4 < view[0] ||
      x + width + height / 4 > view[2] || y - height < view[1] || y + height > view[3]) fail('unavailable');
}

function appendText(parts, value, font) {
  const units = parts.units + value.length;
  if (units > maxTextUnits) fail('size');
  parts.units = units;
  parts.values.push(value);
  parts.fonts.push(font);
}

async function extractItems(page, view, texRuns) {
  const reader = page.streamTextContent({ disableNormalization: true, includeMarkedContent: true }).getReader();
  const parts = { units: 0, values: [], fonts: [], items: [] };
  let items = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { complete = true; break; }
      for (const item of value.items) {
        if (++items > maxItems) fail('size');
        if (typeof item.str !== 'string' || !item.str.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(item.str)) fail('unavailable');
        if (texRuns && item.str && item.dir !== 'ltr') fail('unavailable');
        // PDF.js can emit an isolated layout space at a TeX font change.
        // Keep it separate so a continuation can check its position.
        if (item.str) checkBounds(item, view, texRuns && item.str === ' ' && item.hasEOL === false);
        appendText(parts, item.str + (item.hasEOL ? '\n' : ''), item.fontName);
        parts.items.push(item);
      }
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return parts;
}

function uniqueQuoteOffset(text, quote) {
  const from = text.indexOf(quote);
  return from >= 0 && text.indexOf(quote, from + 1) < 0 ? from : -1;
}

function isType1WordGap(run, index, adjustment) {
  // A PDF TJ adjustment moves the next glyph right when negative. Use only
  // isolated, in-flow forward gaps of 0.2 to 0.5 em in the admitted TeX profile.
  return adjustment >= -500 && adjustment <= -200 &&
    /\S$/u.test(run[index - 1]?.unicode ?? '') && /^\S/u.test(run[index + 1]?.unicode ?? '');
}

const samePoint = (a, b) => Math.abs(a - b) <= pointTolerance;
const texLength = value => value.replace(texLayout, '').length;

function texPaintMetrics(run, size) {
  const leading = typeof run[0] === 'number' ? run[0] : 0;
  if ((typeof run[0] === 'number' && typeof run[1] !== 'object') || typeof run.at(-1) === 'number') return null;
  // The extracted width starts at the first glyph, after the leading gap.
  let advance = leading;
  for (const glyph of run) {
    if (typeof glyph === 'number') advance -= glyph;
    else {
      if (!Number.isFinite(glyph.width) || glyph.width <= 0) return null;
      advance += glyph.width;
    }
  }
  if (advance <= 0) return null;
  return { leading, width: advance * size / 1000 };
}

function verifiedTexJoin(left, right, intervening, fnArray, OPS) {
  if (!right.rendered.continues || right.runIndex !== left.runIndex + 1 || left.item.hasEOL ||
      left.item.fontName === right.item.fontName || left.rendered.size !== right.rendered.size) return false;
  const operations = fnArray.slice(left.rendered.operation + 1, right.rendered.operation);
  if (operations.filter(op => op === OPS.setFont).length !== 1 ||
      operations.some(op => op !== OPS.setFont && op !== OPS.dependency)) return false;

  const [leftX, leftY] = left.item.transform.slice(4);
  const [rightX, rightY] = right.item.transform.slice(4);
  const endX = leftX + left.item.width;
  const gap = -right.metrics.leading * right.rendered.size / 1000;
  if (!samePoint(leftY, rightY) || !samePoint(rightX - endX, gap)) return false;
  if (right.metrics.leading === 0) return intervening.length === 0;
  if (right.metrics.leading < -500 || right.metrics.leading > -200 || intervening.length !== 1) return false;
  const [space] = intervening;
  return space.str === ' ' && !space.hasEOL && space.height === 0 && space.fontName === left.item.fontName &&
    samePoint(space.transform[4], endX) && samePoint(space.transform[5], leftY) && samePoint(space.width, gap);
}

function verifyInlineTexQuote(glyphRuns, items, from, length, fnArray, OPS) {
  const byOffset = new Map();
  let offset = 0;
  for (const [index, text] of glyphRuns.values.entries()) {
    if (text) byOffset.set(offset, index);
    offset += texLength(text);
  }
  let textOffset = 0;
  let glyphOffset = 0;
  const matched = [];
  for (const [index, value] of items.values.entries()) {
    if (textOffset >= from + length) break;
    const item = items.items[index];
    if (textOffset + value.length > from && item.str && item.height > 0) {
      const runIndex = byOffset.get(glyphOffset);
      const rendered = glyphRuns.rendered[runIndex];
      if (!rendered || glyphRuns.values[runIndex] !== item.str || glyphRuns.fonts[runIndex] !== item.fontName) return false;
      const metrics = texPaintMetrics(rendered.run, rendered.size);
      if (!metrics || !samePoint(metrics.width, item.width) || !samePoint(rendered.size, item.transform[0]) ||
          !samePoint(rendered.size, item.transform[3])) return false;
      const previous = matched.at(-1);
      const current = { index, item, runIndex, rendered, metrics };
      if (previous && !verifiedTexJoin(previous, current, items.items.slice(previous.index + 1, index), fnArray, OPS)) return false;
      matched.push(current);
    }
    textOffset += value.length;
    glyphOffset += texLength(value);
  }
  if (matched.length < 2) return false;
  const first = matched[0];
  const last = matched.at(-1);
  const [left, baseline] = first.item.transform.slice(4);
  const right = last.item.transform[4] + last.item.width;
  // Other ink on the same baseline must stay outside the joined run.
  return !items.items.some((item, index) => (index < first.index || index > last.index) && item.str && item.height > 0 &&
    samePoint(item.transform[5], baseline) && item.transform[4] < right - pointTolerance &&
    item.transform[4] + item.width > left + pointTolerance);
}

async function checkSelectedPage({ bytes, page: pageNumber, quote }) {
  const admitted = admitSavedPdfContainer(bytes, pageNumber, maxSavedPdfEvidencePage, fail);
  const { texRuns } = admitted;
  // The parser runs in a disposable thread with no URL, CMap/font URL, external
  // images, rasterization, runtime fetch or selected-page annotation processing.
  globalThis.fetch = async () => fail('unavailable');
  const { AnnotationMode, getDocument, OPS, VerbosityLevel, version } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (version !== '6.5.438') fail('unavailable');
  // The pinned Node renderer runs in this thread. In this version PDF.js warns
  // synchronously before its fallback scan, even with stopAtErrors enabled.
  // Recovery could discover references outside the already admitted index.
  console.warn = message => {
    if (message === 'Warning: Indexing all PDF objects') fail('unavailable');
  };
  const task = getDocument({
    data: bytes, stopAtErrors: true, disableFontFace: true, enableXfa: false,
    useSystemFonts: false, useWorkerFetch: false, useWasm: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, maxImageSize: 0, verbosity: VerbosityLevel.WARNINGS,
  });
  try {
    const document = await task.promise;
    if (document.numPages !== admitted.pages) fail('unavailable');
    const page = await document.getPage(pageNumber);
    const view = page.view;
    if (page.ref?.num !== admitted.ref.number || page.ref?.gen !== admitted.ref.generation ||
      page.rotate !== 0 || page.userUnit !== 1 || (await document.getOptionalContentConfig()).getOrder() !== null ||
      !view?.every(value => Number.isFinite(value) && Math.abs(value) <= 16_384) ||
      !(view[2] > view[0] && view[3] > view[1]) || view[2] - view[0] > maxPagePoints ||
      view[3] - view[1] > maxPagePoints) fail('unavailable');
    const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    if (fnArray.length > maxOps) fail('size');
    const plainOps = new Set([
      OPS.dependency, OPS.save, OPS.restore, OPS.transform, OPS.beginText, OPS.endText, OPS.setFont,
      OPS.setCharSpacing, OPS.setWordSpacing, OPS.setHScale, OPS.setLeading, OPS.setTextRise,
      OPS.moveText, OPS.setLeadingMoveText, OPS.setTextMatrix, OPS.nextLine,
    ]);
    const glyphRuns = { units: 0, values: [], fonts: [], rendered: [] };
    let activeFont;
    let activeSize;
    let texRunIndex = 0;
    for (const [index, op] of fnArray.entries()) {
      if (op === OPS.setFont) [activeFont, activeSize] = argsArray[index] ?? [];
      if (plainOps.has(op) || (op === OPS.setTextRenderingMode && argsArray[index]?.[0] === 0) ||
          (op === OPS.setFillRGBColor && argsArray[index]?.[0] === '#000000')) continue;
      if (op !== OPS.showText) fail('unavailable');
      const run = argsArray[index]?.[0];
      if (!Array.isArray(run) || run.length > maxTextUnits) fail('size');
      let text = '';
      let glyphCount = 0;
      for (const [glyphIndex, glyph] of run.entries()) {
        if (typeof glyph === 'number') {
          if (texRuns && isType1WordGap(run, glyphIndex, glyph)) text += ' ';
        } else {
          if (typeof glyph?.unicode !== 'string' || !glyph.unicode.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(glyph.unicode) ||
              glyph.isInFont === false || glyph.operatorListId != null || glyph.isRotated) fail('unavailable');
          text += glyph.unicode;
          glyphCount++;
        }
        if (text.length + glyphRuns.units > maxTextUnits) fail('size');
      }
      if (texRuns && glyphCount) {
        const raw = texRuns[texRunIndex];
        if (glyphCount !== raw?.glyphs || activeSize !== raw.size || typeof activeFont !== 'string' || !activeFont) fail('unavailable');
        glyphRuns.rendered.push({ run, size: activeSize, continues: raw.continues, operation: index });
        texRunIndex++;
      } else glyphRuns.rendered.push(null);
      appendText(glyphRuns, text, activeFont);
    }
    if (texRuns && texRunIndex !== texRuns.length) fail('unavailable');
    const items = await extractItems(page, view, texRuns);
    const extracted = items.values.join('');
    const painted = glyphRuns.values.join('');
    // PDF.js can omit or truncate text outside the page's effective box. Require
    // the same glyph sequence before locating the literal within a complete run.
    const layout = texRuns ? texLayout : /\s/gu;
    if (painted.replace(layout, '') !== extracted.replace(layout, '')) fail('unavailable');
    const extractedAt = uniqueQuoteOffset(extracted, quote);
    if (extractedAt < 0) fail('unavailable');
    const paintedAt = uniqueQuoteOffset(painted, quote);
    const itemIndex = items.values.findIndex(value => value.includes(quote));
    const runIndex = glyphRuns.values.findIndex(value => value.includes(quote));
    // Keep the existing single-run proof at the same logical glyph position.
    if (paintedAt >= 0 && itemIndex >= 0 && runIndex >= 0 && (!texRuns || items.fonts[itemIndex] === glyphRuns.fonts[runIndex]) &&
        extracted.slice(0, extractedAt).replace(layout, '').length === painted.slice(0, paintedAt).replace(layout, '').length) return;
    if (!texRuns || !verifyInlineTexQuote(glyphRuns, items, extractedAt, quote.length, fnArray, OPS)) fail('unavailable');
  } finally {
    await task.destroy();
  }
}

function runReader(copy, page, quote, signal) {
  let worker;
  try {
    worker = new Worker(new URL(import.meta.url), {
      workerData: { type: jobType, bytes: copy, page, quote },
      transferList: [copy.buffer],
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
    });
  } catch {
    fail('busy');
  }
  let timer;
  let abort;
  const result = new Promise(resolve => {
    timer = setTimeout(() => resolve('busy'), maxWorkMs);
    abort = () => resolve('unavailable');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    worker.once('message', resolve);
    worker.once('exit', () => resolve('unavailable'));
    worker.once('error', error => resolve(error?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'size' : 'unavailable'));
  });
  return result.finally(async () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    await worker.terminate();
  });
}

export async function projectSavedPdfExcerpt(bytes, selection, { signal } = {}) {
  signal?.throwIfAborted();
  const { page, quote } = selection ?? {};
  if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(page) || page < 1 ||
      page > maxSavedPdfEvidencePage || !isSavedPdfExcerptQuote(quote)) fail('input');
  if (bytes.byteLength > maxSavedPdfEvidenceBytes) fail('size');
  if (activeReaders >= maxReaders) fail('busy');
  activeReaders++;
  try {
    const copy = new Uint8Array(bytes);
    const sha256 = createHash('sha256').update(copy).digest('hex');
    const result = await runReader(copy, page, quote, signal);
    signal?.throwIfAborted();
    if (result !== null) fail(result);
    return { sha256, page, quote, source: savedPdfExcerptSource };
  } finally {
    activeReaders--;
  }
}

if (!isMainThread && workerData?.type === jobType) {
  try {
    await checkSelectedPage(workerData);
    parentPort.postMessage(null);
  } catch (error) {
    parentPort.postMessage(error?.code === 'pdf-excerpt-size' ? 'size' : 'unavailable');
  }
}
