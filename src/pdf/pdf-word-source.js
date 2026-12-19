import { canvasPng, paintPage, pdfPageReading, recognitionRaster } from './engine.js';
import { openPdfGlyphReader } from './edit/replacement-client.js';
import { pageRunLimit, pageTextLimit, readingProjection } from './layout.js';
import { readMarkedPageText } from './marked-content.js';
import { openRecognition, recognitionAssets, removeRecognizedCjkSpacing } from './ocr.js';
import { changedOcrRegions, ocrWordKey } from './ocr-review.js';
import { readMixedWordTables, scanCoversArea } from './pdf-word-mixed.js';
import { joinLayoutWordListPages, recoverLayoutWordLists } from './pdf-word-list-layout.js';
import { recoverWordLists, wordListContent } from './pdf-word-lists.js';
import { refineScanParagraphs, scanWordLayout } from './pdf-word-scan-layout.js';
import { applyScanMarkerReviews, reviewScanMarkers, scanQuoteFragment } from './pdf-word-scan-markers.js';
import { wordCellParts, wordLinkParts, wordReviewedCells, wordTableRows } from './pdf-word-table-model.js';
import { resolveWordLinks, sourceWordLinks } from './pdf-word-links.js';
import { wordMarkedRuns } from './pdf-word-tags.js';
import { recoverWordTaggedTables, wordTableFragments } from './pdf-word-tables.js';
import { readPdfWordStructure } from './preflight-client.js';
import { detectableScanAreas } from './searchable-regions.js';
import { runInTableArea, tableContainsBox } from './table-grid.js';
import { bindNativeTableRuns, clearRulingInk, nativeRuledTables, nativeTableRuns, openPdfTableDetection, recoverRuledTables,
  refineRuledScanWords, relativeArea, ruledTableArea, scanWords } from './table-source.js';
import { overlapArea, renderedImageAreas, subtractArea } from './viewport.js';

export const wordPageLimit = 200;
const maxText = 3_000_000;
const maxImages = 56 * 1024 * 1024;
const maxFiguresPerPage = 24;
const retainedScanPositionLimit = 90_000;

function renderedArea(view) {
  if (!Number.isFinite(view.width * view.height) || view.width <= 0 || view.height <= 0) throw new Error('The page dimensions are invalid.');
  return Math.min(2.4, Math.sqrt(1_950_000 / (view.width * view.height)), 1600 / Math.max(view.width, view.height));
}

async function picture(canvas, view, area, signal, omitPlain = false) {
  if (!area) return { kind: 'image', blob: await canvasPng(canvas, signal), width: view.width, height: view.height };
  const x = Math.floor(area.x * canvas.width / view.width);
  const y = Math.floor(area.y * canvas.height / view.height);
  const right = Math.ceil((area.x + area.width) * canvas.width / view.width);
  const bottom = Math.ceil((area.y + area.height) * canvas.height / view.height);
  const crop = document.createElement('canvas');
  crop.width = Math.max(1, Math.min(canvas.width, right) - x);
  crop.height = Math.max(1, Math.min(canvas.height, bottom) - y);
  try {
    const context = crop.getContext('2d');
    context.drawImage(canvas, x, y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    if (omitPlain && plainPicture(context.getImageData(0, 0, crop.width, crop.height).data)) return null;
    return { kind: 'image', area, blob: await canvasPng(crop, signal), width: area.width, height: area.height };
  } finally { crop.width = crop.height = 0; }
}

function plainPicture(pixels) {
  for (let index = 4; index < pixels.length; index += 4) {
    if (Math.abs(pixels[index] - pixels[0]) > 4 || Math.abs(pixels[index + 1] - pixels[1]) > 4 ||
        Math.abs(pixels[index + 2] - pixels[2]) > 4) return false;
  }
  return true;
}

const placed = (view, block) => ({ x: block.area.x, right: block.area.x + block.area.width, y: view.height - block.area.y, block });

function reviewedWordTable({ input, grid, merges = [], header }, partsForCell) {
  return { kind: 'table', area: input.area, columns: [0, ...grid.columns, 1], cells: wordReviewedCells(grid, merges, header, partsForCell) };
}

function applyReviewedTables(reviews, items, view, native, linkSpans) {
  if (!reviews.length) return [];
  const sourceRuns = nativeTableRuns(items, view);
  return reviews.map((review) => {
    const bound = bindNativeTableRuns(review.input, sourceRuns);
    if (!bound?.size) throw new Error('Select the complete table, including both edges of its text.');
    const used = [...bound.values()];
    if (used.some((item) => native.used.has(item))) {
      throw new Error('The selected region overlaps a table that is already included. Choose a separate area.');
    }
    for (const item of used) native.used.add(item);
    const spansForRun = (run) => linkSpans.get(bound.get(run));
    return reviewedWordTable(review, (cell) => wordCellParts(cell, spansForRun));
  });
}

function includeWordPageSize(running, { blocks }) {
  for (const block of blocks) {
    if (block.kind === 'table') {
      for (const row of wordTableRows(block)) for (const cell of row) running.text += cell.text.length;
    } else if (block.kind === 'list') {
      for (const part of wordListContent(block)) running.text += part.text.length;
    } else if (block.blob) running.images += block.blob.size;
    else running.text += block.text?.length ?? 0;
  }
  if (running.text > maxText || running.images > maxImages) {
    throw new Error('Choose fewer pages or clear Include pictures to keep the Word copy within the local size limit.');
  }
}

export function replacePdfWordPage(pages, updated) {
  const next = pages.map((page) => page.number === updated.number ? updated : page);
  const size = { text: 0, images: 0 };
  for (const page of next) includeWordPageSize(size, page);
  return joinLayoutWordListPages(next);
}

function recognizedParagraphSource(recognition, raw) {
  const paragraphs = recognition.blocks?.flatMap((block) => block.paragraphs ?? []).map(({ text }) => text).filter(Boolean);
  return paragraphs?.length && raw.length <= pageTextLimit ? paragraphs : raw.slice(0, pageTextLimit).split(/\n\s*\n/u);
}

function recognizedParagraphLengths(source, words) {
  let index = 0;
  const lengths = [];
  for (const paragraph of source) {
    const tokens = paragraph.match(/\S+/gu) ?? [];
    if (!tokens.every((token) => words[index++]?.text === token)) return null;
    lengths.push(tokens.length);
  }
  return index === words.length ? lengths : null;
}

function recognizedParagraphs(source, lengths, words) {
  let offset = 0;
  const projected = lengths ? lengths.map((count) => {
    const parts = [];
    for (let i = 0; i < count; i++) parts.push(words[offset++].text);
    return parts.join(' ');
  }) : source;
  return projected.map((paragraph) => removeRecognizedCjkSpacing(paragraph.trim().replace(/\s+/gu, ' ')))
    .filter(Boolean).map((paragraph) => ({ kind: 'paragraph', text: paragraph }));
}

function retainedScanTextEdits(saved, review) {
  if (!saved || !review) return undefined;
  const { region } = review;
  if (saved.width !== region.width || saved.height !== region.height || saved.count !== region.words.length) return undefined;
  for (const { index, word } of saved.targets) {
    const current = region.words[index];
    if (word.text !== current.text || word.x !== current.x || word.y !== current.y ||
        word.width !== current.width || word.height !== current.height || word.line !== current.line) return undefined;
  }
  return saved.edits;
}

export const pdfWordScanTextKey = (language, page) => language + ':' + page;

export function savePdfWordScanTextEdits(scan, edits) {
  const { region } = scan.textReview;
  const targets = region.words.flatMap((word, index) => edits.has(ocrWordKey(scan.number, region.id, index)) ? [{ index, word }] : []);
  return { edits, targets, width: region.width, height: region.height, count: region.words.length };
}

function scanWordCorrections(scan, edits) {
  if (!edits?.size) return new Map();
  const { region } = scan.textReview;
  const [changed] = changedOcrRegions({ pages: [{ page: scan.number, review: [region] }] }, edits);
  const corrections = new Map();
  if (changed) {
    for (const [index, word] of region.words.entries()) {
      if (word.text !== changed.words[index].text) corrections.set(word, changed.words[index].text);
    }
  }
  return corrections;
}

function correctedScanWords(words, markerReviews, corrections) {
  const revised = applyScanMarkerReviews(words, markerReviews);
  if (!corrections.size) return revised;
  return revised.map((word, index) => corrections.has(words[index]) ? { ...word, text: corrections.get(words[index]) } : word);
}

const hasRecognizedWords = (text) => /[\p{L}\p{N}]/u.test(text);
const scanOrigin = { x: 0, y: 0 };
const scanTableAreas = (rulings, scale) => rulings.map((rule) => ruledTableArea(rule, scanOrigin, scale).area);

function hasAdjacentBodyLines(words, reserved) {
  const lines = new Map();
  for (const word of words) {
    if (!lines.has(word.line) && hasRecognizedWords(word.text) && !reserved.some((area) => runInTableArea(word, area))) lines.set(word.line, word);
  }
  const ordered = [...lines.values()].sort((a, b) => a.baseline - b.baseline);
  return ordered.some((word, index) => {
    if (!index) return false;
    const previous = ordered[index - 1];
    const height = Math.min(word.lineHeight ?? word.height, previous.lineHeight ?? previous.height);
    const gap = word.baseline - previous.baseline;
    return gap >= height * .5 && gap <= height * 2.65;
  });
}

function retainsRecognizedWords(original, candidate, reserved) {
  const counts = new Map();
  const key = (word) => {
    const text = word.text.normalize('NFC');
    if (!hasRecognizedWords(text)) return '';
    const region = reserved.findIndex((area) => runInTableArea(word, area));
    return region + ':' + (/\p{N}/u.test(text) ? text : text.replace(/[.,]$/u, ''));
  };
  for (const word of candidate) {
    const text = key(word);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return original.every((word) => {
    const text = key(word);
    if (!text) return true;
    const count = counts.get(text) ?? 0;
    counts.set(text, count - 1);
    return count > 0;
  });
}

async function recognizeWordScan(engine, raster, reserved, { inferLists, language, signal }) {
  const { blob, scale } = raster;
  const checkMarkers = inferLists && ['chi_sim+eng', 'chi_tra+eng'].includes(language);
  const quoteFragments = new WeakSet();
  const inspect = checkMarkers ? (run, word) => {
    if (scanQuoteFragment(run, word)) quoteFragments.add(run);
  } : undefined;
  const read = async (mode) => {
    const recognized = await engine.read(await blob.arrayBuffer(), { output: { text: true, blocks: true },
      options: { tessedit_pageseg_mode: mode } });
    const value = recognized.text ?? '';
    const words = value.length <= pageTextLimit ? scanWords(recognized.blocks, scanOrigin, scale, inspect) : [];
    return { recognized, value, words };
  };
  let reading = await read(reserved.length ? '11' : '6');
  if (!hasRecognizedWords(reading.value)) reading = await read('3');
  else if (reserved.length && reading.words.length < pageRunLimit && hasAdjacentBodyLines(reading.words, reserved)) {
    // Sparse recognition can drop short labels beside readable body text or inside ruled cells.
    const automatic = await read('3').catch(() => {
      signal.throwIfAborted();
      return reading;
    });
    if (automatic.words.length > reading.words.length && retainsRecognizedWords(reading.words, automatic.words, reserved)) reading = automatic;
  }
  const { words, value } = reading;
  const complete = inferLists && words.length > 0 && words.length < pageRunLimit &&
    words.map(({ text }) => text).join('').replace(/\s+/gu, '') === value.replace(/\s+/gu, '');
  const markerReviews = complete && checkMarkers ? await reviewScanMarkers(engine, raster, words, quoteFragments, reserved, signal) : [];
  return { ...reading, complete, markerReviews };
}

function detectedTableAreas(tables, view) {
  return tables.map(({ area, rows, columns }) => ({ box: relativeArea(area, view), rows, columns }));
}

function claimScannedWords(area, words, claimed = new Set()) {
  const inset = { x: area.x + .75, y: area.y + .75, width: area.width - 1.5, height: area.height - 1.5 };
  for (const word of words) {
    if (!runInTableArea(word, area) && !overlapArea(word, inset)) continue;
    if (word.x < area.x - .75 || word.x + word.width > area.x + area.width + .75 ||
        word.y < area.y - .75 || word.y + word.height > area.y + area.height + .75) {
      throw new Error('The table selection cuts through a recognized word. Redraw it around the complete table.');
    }
    if (claimed.has(word)) throw new Error('The selections contain the same recognized word. Draw a separate area for each table.');
    claimed.add(word);
  }
}

export function reviewPdfWordScanPage(scan, reviews, edits) {
  const { number, view, words, unread, rulings, scale, paragraphs, annotations, inferLists } = scan;
  const notices = [...scan.notices];
  const corrections = scanWordCorrections(scan, edits);
  const claimed = new Set();
  const reviewed = reviews.map((review) => {
    if (!review.recognized) throw new Error('This page needs a table selection from its scan.');
    claimScannedWords(review.input.area, words, claimed);
    return reviewedWordTable(review);
  });
  const remaining = words.filter((word) => !claimed.has(word));
  const recovered = recoverRuledTables(rulings, view, scale, remaining, reviewed.map(({ area }) => area));
  if (recovered.review) notices.push('tables');
  if (recovered.lowConfidence && !notices.includes('ocrLow')) notices.push('ocrLow');
  if (hasUnreadTableInk(reviews, unread)) notices.push('scanInk');
  const tables = [...reviewed, ...recovered.tables];
  let blocks = paragraphs;
  if (corrections.size) {
    const { source, lengths, region } = scan.textReview;
    blocks = recognizedParagraphs(source, lengths, correctedScanWords(region.words, scan.markerReviews, corrections));
  }
  const literalParagraphs = !tables.length && Boolean(scan.textReview);
  if (tables.length || inferLists || literalParagraphs) {
    const outside = remaining.filter((word) => !recovered.used.has(word));
    const insertions = tables.map((table) => placed(view, table)).sort((a, b) => b.y - a.y || a.x - b.x);
    const reserved = inferLists ? scanTableAreas(rulings, scale) : [];
    const layoutWords = correctedScanWords(outside, scan.markerReviews, corrections).filter(({ text }) => text);
    const layout = scanWordLayout(layoutWords, view, number, { insertions, inferLists, reserved, literalParagraphs });
    if (tables.length || !layout.truncated && layout.blocks.some(({ kind }) => kind === 'list')) {
      if (layout.truncated) notices.push('partial');
      blocks = layout.blocks;
    } else if (literalParagraphs && !layout.truncated) {
      blocks = refineScanParagraphs(blocks, layout.blocks);
    }
  }
  return { number, mode: 'ocr', notices, blocks: [...blocks, ...annotations], scanReview: true,
    detectedTables: detectedTableAreas(recovered.reviewAreas, view) };
}

function hasUnreadTableInk(reviews, unread) {
  return reviews.some(({ grid }) => grid.cells.some((row) => row.some((cell) => cell.unread))) ||
    unread.some((ink) => !reviews.some(({ input }) => tableContainsBox(input.area, ink)));
}

export async function preparePdfWord({ reader, file, password, pages, recognizeScans, language, includeImages, inferLists = true,
  reviewedTables, reviewedScanText, mixedSnapshot, linkedPages = pages, signal, progress }) {
  if (!(await reader.info).extractAllowed) throw new Error('This PDF restricts content extraction.');
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  const selected = new Set(pages);
  const destinations = linkedPages === pages ? selected : new Set(linkedPages);
  const hasReadingTags = await reader.hasReadingTags().catch(() => false);
  signal.throwIfAborted();
  let structure = { records: [], partial: false };
  if (file && hasReadingTags) {
    structure = await readPdfWordStructure(file, pages, signal).catch(() => ({ records: [], partial: true }));
    signal.throwIfAborted();
  }
  const fragments = wordTableFragments(structure.records, selected);
  let recognition;
  let tables;
  let glyphReader;
  let retainedScanBoxes = 0;
  const size = { text: 0, images: 0 };
  const result = [];

  function retainScan({ words, unread }) {
    const count = words.length + unread.length;
    if (retainedScanBoxes + count > retainedScanPositionLimit) return false;
    retainedScanBoxes += count;
    return true;
  }

  let reading;
  function recognizePage(number) {
    reading = { page: number, done: result.length, total: pages.length, recognizing: true };
    progress(reading);
    return recognition ??= openRecognition(language, recognitionAssets(), signal,
      ocrLoad => progress({ ...reading, ocrLoad }));
  }

  async function glyphs(number) {
    if (!file) return [];
    try {
      glyphReader ??= openPdfGlyphReader(file, typeof password === 'string' ? password : undefined, signal);
      return await glyphReader.read(number);
    } catch {
      signal.throwIfAborted();
      return [];
    }
  }

  async function convertPage(number) {
    const page = await reader.page(number);
    try {
      const view = page.getViewport({ scale: 1 });
      const scale = renderedArea(view);
      const tagged = fragments.pages.get(number);
      const taggedLists = structure.listPages?.get(number);
      const reviews = reviewedTables?.get(number) ?? [];
      const textOptions = { disableNormalization: reviews.length > 0 };
      const markedText = (tagged || taggedLists) && await readMarkedPageText(page, signal, textOptions).catch(() => null);
      const marked = markedText && !markedText.limited ? wordMarkedRuns(page.ref, view, markedText.items) : null;
      const items = marked ? markedText.items.filter((item) => typeof item.str === 'string') : (await page.getTextContent(textOptions)).items;
      signal.throwIfAborted();
      const hasText = items.some((item) => item.str?.trim());
      const notices = [];
      if (!hasText) {
        if (reviews.some(({ recognized }) => !recognized)) throw new Error('The reviewed table text is no longer available on this page.');
        let reading;
        let refinedScan;
        let scanRules = [];
        if (recognizeScans) {
          try {
            await paintPage(page, canvas, scale, 1, signal);
            tables ??= openPdfTableDetection(signal);
            scanRules = (await tables.read(canvas, scale, { multiple: true })).filter((grid) => grid.columns.length >= 3 && grid.rows.length >= 3);
          } catch { signal.throwIfAborted(); notices.push('layout'); }
          try {
            const engine = await recognizePage(number);
            const raster = await recognitionRaster(page, canvas, signal, {
              prepareCanvas: scanRules.length ? (bitmap, recognitionScale) => {
                for (const grid of scanRules) clearRulingInk(bitmap, recognitionScale, grid.strokes, scale, scanOrigin, scanOrigin);
              } : undefined,
            });
            reading = await recognizeWordScan(engine, raster, scanTableAreas(scanRules, scale), { inferLists, language, signal });
            if (scanRules.length && reading.value.length <= pageTextLimit && reading.words.length < pageRunLimit) {
              const area = { ...scanOrigin, width: view.width, height: view.height };
              refinedScan = await refineRuledScanWords(engine, raster, reading.words, { area, scale, rulings: scanRules }, signal);
            }
          } catch { signal.throwIfAborted(); notices.push('ocrFailed'); }
        }
        const annotations = (await pdfPageReading(page, view, [])).blocks;
        const { recognized, value = '', words: originalWords = [], complete, markerReviews } = reading ?? {};
        const { words, unread } = refinedScan ?? { words: originalWords, unread: [] };
        if (hasRecognizedWords(value) || words.length) {
          if (value.length > pageTextLimit) notices.push('partial');
          if (Number.isFinite(recognized.confidence) && recognized.confidence < 70) notices.push('ocrLow');
          const source = recognizedParagraphSource(recognized, value);
          const paragraphLengths = recognizedParagraphLengths(source, originalWords);
          const paragraphs = recognizedParagraphs(source, paragraphLengths, applyScanMarkerReviews(originalWords, markerReviews));
          if (words.length && words.length < pageRunLimit) {
            const scan = { number, view: { width: view.width, height: view.height }, words, unread, scale, paragraphs, annotations, notices, inferLists: complete, markerReviews,
              rulings: scanRules.map(({ columns, rows }) => ({ columns, rows })) };
            if (!scanRules.length && paragraphLengths && originalWords.length && value.length <= pageTextLimit) {
              scan.textReview = { source, lengths: paragraphLengths,
                region: { id: 0, width: view.width, height: view.height, words: originalWords } };
            }
            const retained = retainScan(scan);
            const savedText = reviewedScanText?.get(pdfWordScanTextKey(language, number));
            const edits = retained ? retainedScanTextEdits(savedText, scan.textReview) : undefined;
            const record = reviewPdfWordScanPage(scan, reviews, edits);
            if (retained) {
              record.scan = scan;
              record.scanTextEdits = edits;
            }
            return record;
          }
          if (reviews.length) throw new Error('The scan needs complete word positions to apply its reviewed tables. Try fewer pages or a clearer scan.');
          if (words.length >= pageRunLimit && !notices.includes('partial')) notices.push('partial');
          return { number, mode: 'ocr', notices, blocks: [...paragraphs, ...annotations] };
        }
        if (recognizeScans && reviews.length) throw new Error('The scan could not be read. Its reviewed tables are still available when recognition succeeds.');
        if (includeImages) {
          await paintPage(page, canvas, scale, 1, signal);
          return { number, mode: 'image', notices, blocks: [await picture(canvas, view, null, signal), ...annotations] };
        }
        return { number, mode: annotations.length ? 'partial' : 'omitted', notices: [...notices, 'noText'], blocks: annotations };
      }

      const links = await sourceWordLinks(reader, number, view, destinations, signal).catch(() => []);
      signal.throwIfAborted();
      const linkSpans = await resolveWordLinks(view, items, links, () => glyphs(number));
      signal.throwIfAborted();
      function project(item) {
        const projection = readingProjection(view, item);
        const spans = linkSpans.get(item);
        if (spans) projection.parts = wordLinkParts(item.str.trim(), spans);
        return projection;
      }
      const native = recoverWordTaggedTables(tagged, view, marked, project);
      if (native.review || fragments.incomplete.has(number) || structure.partial && number === pages[0]) notices.push('tableStructure');
      const reviewed = applyReviewedTables(reviews.filter(({ recognized }) => !recognized), items, view, native, linkSpans);
      const remaining = items.filter((item) => !native.used.has(item));
      let recovered = { tables: [], used: new Set(), reviewAreas: [] };
      let rulings = [];
      let rendered = false;
      const images = [];
      try {
        await paintPage(page, canvas, scale, 1, signal, undefined, 'display', undefined, undefined, undefined,
          { recordImages: includeImages || recognizeScans });
        rendered = true;
        tables ??= openPdfTableDetection(signal);
        const partsForCell = linkSpans.size ? (cell) => wordCellParts(cell, (run) => linkSpans.get(run.item)) : undefined;
        rulings = await tables.read(canvas, scale, { multiple: true });
        recovered = nativeRuledTables(rulings, view, scale, remaining,
          [...native.tables, ...reviewed].map(({ area }) => area), partsForCell);
      } catch { signal.throwIfAborted(); notices.push('layout'); }
      if (recovered.review) notices.push('tables');
      const nativeTables = [...native.tables, ...reviewed, ...recovered.tables];
      const nativeAreas = nativeTables.map(({ area }) => area);
      const scanAreas = rendered && recognizeScans ? detectableScanAreas(page.imageCoordinates, view).areas : [];
      const mixed = scanAreas.length ? await readMixedWordTables({ page, view, scale, rulings, areas: scanAreas, nativeAreas,
        previous: mixedSnapshot?.number === number ? mixedSnapshot : undefined, recognition: () => recognizePage(number),
        retain: retainScan, signal }) : null;
      if (mixed?.failed) notices.push('ocrFailed');
      if (mixed?.lowConfidence) notices.push('ocrLow');
      const scanReviews = recognizeScans ? reviews.filter(({ recognized }) => recognized) : [];
      const mixedWords = mixed?.records.flatMap(({ scan }) => scan?.words ?? []) ?? [];
      const claimedMixedWords = new Set();
      const confirmedScans = scanReviews.map((review) => {
        const { area } = review.input;
        if (!scanCoversArea(area, scanAreas)) throw new Error('Select the table inside its scanned picture.');
        if (nativeAreas.some((box) => overlapArea(area, box) > 0)) throw new Error('The scanned area overlaps an editable table. Choose a separate area.');
        claimScannedWords(area, mixedWords, claimedMixedWords);
        return reviewedWordTable(review);
      });
      if (mixed && (hasUnreadTableInk(scanReviews, mixed.records.flatMap(({ scan }) => scan?.unread ?? [])) ||
          mixed.records.some(({ hasUnread, scan, area }) => hasUnread && !scan &&
            !confirmedScans.some((table) => tableContainsBox(table.area, area))))) notices.push('scanInk');
      const scannedTables = [...confirmedScans, ...(mixed?.tables.filter(({ area }) =>
        !confirmedScans.some((other) => overlapArea(area, other.area) > 0)) ?? [])];
      if (mixed?.records.some(({ area }) => !scannedTables.some((table) => overlapArea(area, table.area) > 0))) notices.push('scannedTables');
      const allTables = [...nativeTables, ...scannedTables];
      if (rendered && includeImages) {
        const processed = [...reviewed, ...recovered.tables];
        const cuts = scannedTables.map(({ area }) => mixed.records.find((record) =>
          ['x', 'y', 'width', 'height'].every((key) => Math.abs(area[key] - record.area[key]) < .05))?.imageCut ?? area);
        const usable = renderedImageAreas(page.imageCoordinates, view).filter((area) =>
          (!(area.width > view.width * .92 && area.height > view.height * .88) || scannedTables.some((table) => overlapArea(area, table.area) > 0)) &&
          !processed.some((table) => overlapArea(area, table.area) > area.width * area.height * .75));
        if (usable.length > maxFiguresPerPage) notices.push('images');
        const slices = usable.slice(0, maxFiguresPerPage).flatMap((area) => {
          const fragments = cuts.reduce((parts, cut) => parts.flatMap((part) => subtractArea(part, cut)), [area]);
          return fragments.map((part) => ({ area: part, trimmed: part !== area }));
        });
        for (const { area, trimmed } of slices) {
          try {
            const image = await picture(canvas, view, area, signal, trimmed);
            if (!image) continue;
            if (images.length >= maxFiguresPerPage) {
              if (!notices.includes('images')) notices.push('images');
              break;
            }
            images.push(image);
          }
          catch { signal.throwIfAborted(); if (!notices.includes('images')) notices.push('images'); }
        }
      }
      const lists = recoverWordLists(taggedLists, marked, view, project, (item) => native.used.has(item) || recovered.used.has(item));
      if (lists.review) notices.push('listStructure');
      const insertions = [...allTables, ...images, ...lists.blocks].map((block) => placed(view, block)).sort((a, b) => b.y - a.y || a.x - b.x);
      const kept = remaining.filter((item) => !recovered.used.has(item) && !lists.used.has(item));
      const transformLines = inferLists && !hasReadingTags ? (lines, size) => recoverLayoutWordLists(lines, size, number) : undefined;
      const layout = await pdfPageReading(page, view, kept, { retainRuns: true, insertions, transformLines }, project);
      signal.throwIfAborted();
      if (layout.truncated) notices.push('partial');
      const mapped = new Set(layout.blocks.flatMap((block) => block.kind === 'table' ?
        wordTableRows(block).flatMap((row) => row.flatMap(({ parts }) => parts?.map(({ link }) => link) ?? [])) : block.kind === 'list' ?
          [...wordListContent(block)].flatMap(({ parts }) => parts?.map(({ link }) => link) ?? []) :
          (block.parts?.map(({ link }) => link) ?? [])));
      const unmatched = links.filter(({ target }) => !mapped.has(target));
      if (unmatched.length) notices.push('linkPlacement');
      for (const { target } of unmatched) layout.blocks.push({ kind: 'sourceLink', link: target });
      const detectedTables = [...detectedTableAreas(recovered.reviewAreas, view), ...(mixed?.records ?? [])];
      return { number, mode: 'native', notices, blocks: layout.blocks, detectedTables,
        ...(mixed && { mixed: { number, records: mixed.records, areas: scanAreas.map((area) => relativeArea(area, view)) } }) };
    } finally {
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
  }

  try {
    for (const number of pages) {
      signal.throwIfAborted();
      progress({ page: number, done: result.length, total: pages.length });
      let page;
      try { page = await convertPage(number); }
      catch (issue) {
        signal.throwIfAborted();
        if (reviewedTables?.has(number)) throw issue;
        page = { number, mode: 'omitted', notices: ['readFailed'], blocks: [] };
      }
      includeWordPageSize(size, page);
      result.push(page);
    }
    signal.throwIfAborted();
    return joinLayoutWordListPages(result);
  } finally {
    glyphReader?.close();
    if (recognition) await recognition.then((engine) => engine.close(), () => {});
    tables?.close();
    canvas.width = canvas.height = 0;
  }
}
