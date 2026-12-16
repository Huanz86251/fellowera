import { createCanvas } from '@napi-rs/canvas';
import { maxSavedPdfEvidencePage, isSavedPdfExcerptQuote } from '../src/latex/savedPdfEvidence.js';
import { printedTextBox } from '../src/latex/printedText.js';
import { encodeEmbeddedPng } from '../src/pdf/embedded-image-png.js';
import { normalizedViewportBox } from '../src/pdf/viewport.js';
import { validateSavedImagePng } from './latex-saved-image-png.mjs';
import { admitSavedPdfContainer } from './latex-saved-pdf-container.mjs';
import { projectSavedPdfExcerpt } from './latex-saved-pdf-excerpt.mjs';
import { digest, maxPageRuns, maxPngEdge, maxPositionedTextBytes } from './latex-trusted-pdf-contract.mjs';

const pointTolerance = .02;
const pointsMatch = (first, second) => Math.abs(first - second) <= pointTolerance;

function requirePage(value) {
  if (!value) throw new Error('The compiled page is outside the supported evidence profile.');
}

async function withPdf(bytes, inspect) {
  globalThis.fetch = async () => { throw new Error('The PDF runtime has no network provider.'); };
  const runtime = await import('pdfjs-dist/legacy/build/pdf.mjs');
  requirePage(runtime.version === '6.5.438');
  console.warn = message => {
    if (message === 'Warning: Indexing all PDF objects') requirePage(false);
  };
  const task = runtime.getDocument({
    data: Uint8Array.from(bytes), stopAtErrors: true, disableFontFace: true,
    enableXfa: false, useSystemFonts: false, useWorkerFetch: false, useWasm: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false,
    maxImageSize: 0, verbosity: runtime.VerbosityLevel.WARNINGS,
  });
  try {
    const document = await task.promise;
    requirePage(Number.isSafeInteger(document.numPages) && document.numPages > 0 && document.numPages <= maxSavedPdfEvidencePage);
    return await inspect(document, runtime);
  } finally {
    await task.destroy();
  }
}

export function inspectTrustedPdf(bytes) {
  return withPdf(bytes, document => document.numPages);
}

function glyphRun(glyphs, size, readText = false) {
  requirePage(Array.isArray(glyphs) && glyphs.length <= 1024 && typeof glyphs[0] === 'object' && typeof glyphs.at(-1) === 'object');
  let cursor = 0;
  let previous = -1;
  let width = 0;
  let text = '';
  let count = 0;
  for (const [index, glyph] of glyphs.entries()) {
    if (typeof glyph === 'number') {
      requirePage(Number.isFinite(glyph) && Math.abs(glyph) <= 500);
      cursor -= glyph;
      if (readText && glyph >= -500 && glyph <= -200 &&
          /\S$/u.test(glyphs[index - 1]?.unicode ?? '') && /^\S/u.test(glyphs[index + 1]?.unicode ?? '')) text += ' ';
    } else {
      requirePage(glyph && Number.isFinite(glyph.width) && glyph.width > 0 &&
        cursor > previous && cursor - previous >= width - Math.min(110, width * .25));
      previous = cursor;
      width = glyph.width;
      cursor += width;
      if (readText) {
        requirePage(typeof glyph.unicode === 'string' && glyph.unicode.isWellFormed() &&
          !/[\p{Cc}\p{Cf}]/u.test(glyph.unicode) && glyph.isInFont !== false && glyph.operatorListId == null && !glyph.isRotated);
        text += glyph.unicode;
        count++;
      }
    }
  }
  return { width: cursor * size / 1000, text, count };
}

function positionedRun(item, style, font, size, width, viewport) {
  requirePage(style && !style.vertical && Number.isFinite(style.ascent) && Number.isFinite(style.descent) &&
    item.dir === 'ltr' && item.fontName === font && item.height > 0 && pointsMatch(item.width, width) &&
    pointsMatch(item.transform[0], size) && pointsMatch(item.transform[3], size) && isSavedPdfExcerptQuote(item.str));
  const placement = printedTextBox(item, viewport, style);
  requirePage(placement && placement.left > 0 && placement.top > 0 &&
    placement.right < viewport.width && placement.bottom < viewport.height);
  const native = [...viewport.convertToPdfPoint(placement.left, placement.bottom),
    ...viewport.convertToPdfPoint(placement.right, placement.top)];
  const box = normalizedViewportBox(viewport, native);
  requirePage(box);
  return { text: item.str, box };
}

function singleRun({ fnArray, argsArray }, OPS, items, styles, nativeRun, viewport) {
  const operations = new Set([OPS.dependency, OPS.beginText, OPS.endText, OPS.setFont, OPS.moveText, OPS.showText]);
  const textIndex = fnArray.indexOf(OPS.showText);
  const fontIndex = fnArray.indexOf(OPS.setFont);
  requirePage(fnArray.length <= 16 && fnArray.every(op => operations.has(op)) &&
    textIndex >= 0 && fontIndex >= 0 && fnArray.lastIndexOf(OPS.showText) === textIndex &&
    fnArray.lastIndexOf(OPS.setFont) === fontIndex);
  const [font, size] = argsArray[fontIndex];
  requirePage(size === nativeRun.size);
  const { width } = glyphRun(argsArray[textIndex][0], size);
  return [positionedRun(items[0], styles[font], font, size, width, viewport)];
}

function verticalRuns({ fnArray, argsArray }, OPS, items, styles, nativeRuns, viewport) {
  // A line has an explicit Td relative to the text line matrix, then one TJ.
  // In this grammar the font, text matrix scale and writing mode are constant.
  requirePage(fnArray.length === 4 + 2 * items.length &&
    fnArray[0] === OPS.beginText && fnArray[1] === OPS.dependency &&
    fnArray[2] === OPS.setFont && fnArray.at(-1) === OPS.endText);
  const [font, size] = argsArray[2];
  requirePage(argsArray[1]?.length === 1 && argsArray[1][0] === font &&
    typeof font === 'string' && font && Number.isFinite(size) && size > 0);
  let x = 0;
  let y = 0;
  return items.map((item, index) => {
    const move = 3 + index * 2;
    const delta = argsArray[move];
    requirePage(fnArray[move] === OPS.moveText && fnArray[move + 1] === OPS.showText &&
      delta?.length === 2 && delta.every(Number.isFinite) && (!index || delta[1] < -pointTolerance));
    x += delta[0];
    y += delta[1];
    const native = nativeRuns[index];
    const { width, count, text } = glyphRun(argsArray[move + 1][0], size, true);
    const transform = item.transform;
    requirePage(size === native.size && count === native.glyphs && text === item.str &&
      transform?.length === 6 && transform.every(Number.isFinite) && transform[1] === 0 && transform[2] === 0 &&
      pointsMatch(transform[4], x) && pointsMatch(transform[5], y));
    return positionedRun(item, styles[font], font, size, width, viewport);
  });
}

function paintSamples(canvas, runs) {
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const count = width * height;
  const rgb = new Uint8Array(count * 3);
  const coverage = new Uint8Array(count);
  const ink = new Uint32Array(runs.length);
  let previousBottom = 0;
  for (const [index, { box }] of runs.entries()) {
    const left = Math.max(0, Math.floor(box.x * width) - 2);
    const top = Math.max(0, Math.floor(box.y * height) - 2);
    const right = Math.min(width, Math.ceil((box.x + box.width) * width) + 2);
    const bottom = Math.min(height, Math.ceil((box.y + box.height) * height) + 2);
    requirePage(right > left && bottom > top && top >= previousBottom);
    for (let row = top; row < bottom; row++) coverage.fill(index + 1, row * width + left, row * width + right);
    previousBottom = bottom;
  }
  for (let index = 0; index < count; index++) {
    const source = index * 4;
    const pixel = pixels[source];
    requirePage(pixels[source + 1] === pixel && pixels[source + 2] === pixel && pixels[source + 3] === 255);
    rgb.fill(pixel, 3 * index, 3 * index + 3);
    if (pixel === 255) continue;
    const run = coverage[index];
    requirePage(run > 0);
    if (pixel < 100) ink[run - 1]++;
  }
  requirePage(ink.every(count => count > 0));
  return rgb;
}

// Observe matching text moves and glyphs from the pinned, checked native page.
export function projectTrustedPage(bytes, number) {
  requirePage(Number.isSafeInteger(number) && number > 0 && number <= maxSavedPdfEvidencePage);
  const admitted = admitSavedPdfContainer(bytes, number, maxSavedPdfEvidencePage, () => requirePage(false));
  const nativeRuns = admitted.texRuns;
  requirePage(nativeRuns?.length > 0 && nativeRuns.length <= maxPageRuns && nativeRuns.every(run => !run.continues));
  return withPdf(bytes, async (document, { AnnotationMode, OPS }) => {
    const page = await document.getPage(number);
    requirePage(document.numPages === admitted.pages && page.ref?.num === admitted.ref.number &&
      page.ref.gen === admitted.ref.generation && page.rotate === 0 && page.userUnit === 1 &&
      (await document.getOptionalContentConfig()).getOrder() === null && !(await page.getAnnotations({ intent: 'any' })).length);
    const operators = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const limit = nativeRuns.length === 1 ? 16 : 4 + 2 * nativeRuns.length;
    requirePage(operators.fnArray.length <= limit);
    const { items, styles } = await page.getTextContent({ disableNormalization: true });
    const text = items.filter(item => item.str);
    requirePage(text.length === nativeRuns.length);
    const viewport = page.getViewport({ scale: 1 });
    const runs = text.length === 1 ?
      singleRun(operators, OPS, text, styles, nativeRuns[0], viewport) :
      verticalRuns(operators, OPS, text, styles, nativeRuns, viewport);
    requirePage(Buffer.byteLength(JSON.stringify(runs)) <= maxPositionedTextBytes);
    // This existing check independently verifies the full selected page glyph stream.
    const verified = await projectSavedPdfExcerpt(bytes, { page: number, quote: runs[0].text });
    requirePage(verified.sha256 === digest(bytes));

    const renderView = page.getViewport({ scale: maxPngEdge / Math.max(viewport.width, viewport.height) });
    const width = Math.floor(renderView.width);
    const height = Math.floor(renderView.height);
    requirePage(width > 0 && height > 0 && Math.max(width, height) <= maxPngEdge);
    const canvas = createCanvas(width, height);
    try {
      await page.render({ canvas, viewport: renderView, intent: 'display', annotationMode: AnnotationMode.DISABLE }).promise;
      const png = await encodeEmbeddedPng(paintSamples(canvas, runs), null, width, height);
      const actual = validateSavedImagePng(png);
      requirePage(actual.width === width && actual.height === height);
      return { png, pngSha256: digest(png), page: number, pageCount: document.numPages, width, height,
        runs, source: 'pdf-text-layer' };
    } finally {
      canvas.width = canvas.height = 1;
    }
  });
}
