import { readOcrCrop } from './ocr-crop.js';
import { removeRecognizedCjkSpacing, scanWords } from './ocr.js';
import { inkMask, rasterGray } from './raster-lines.js';
import { runInTableArea, tableCellBox, tableColumnLimit, tableGrid, tableRowLimit } from './table-grid.js';
import { measuredCellSides } from './table-merge-boundaries.js';
import { overlappingScanFragment, rereadScanLabel, scanCellCorrection, scanCellSuggestion, uncertainScanLabel } from './table-scan-suggestions.js';
import { overlapArea } from './viewport.js';

const maxCellReads = 48;
const digits = /^\d{1,3}$/u;
const serial = /^\d{1,3}[.．、]?$/u;

function* scanCellCandidates(plans, runs, area, detectionScale) {
  for (const plan of plans) {
    const { area: table, rules, rulings } = plan;
    if (!rulings.strokes || rulings.columns.length - 1 > tableColumnLimit || rulings.rows.length - 1 > tableRowLimit) continue;
    const inside = runs.filter((run) => runInTableArea(run, table));
    const grid = tableGrid({ area: table, rules, runs: inside }, undefined, { retainRuns: true });
    const borders = measuredCellSides(rulings, detectionScale);
    for (const [row, cells] of grid.cells.entries()) {
      const crossing = cells.flatMap((cell) => cell.crossing ? cell.sourceRuns.map(({ run }) => run) : []);
      for (const [col, cell] of cells.entries()) {
        if (cell.crossing) continue;
        const existing = cell.sourceRuns?.length === 1 && digits.test(cell.text) ? cell.sourceRuns[0].run : undefined;
        const sides = borders(row, col);
        if (sides < 3 || sides === 3 && cell.text) continue;
        const box = tableCellBox(table, grid, row, col);
        // Ignore traces of erased rules and never crop a cell cut by the user's selection.
        const inset = 1.8;
        const left = box.x - area.x + inset, top = box.y - area.y + inset;
        const right = left + box.width - inset * 2, bottom = top + box.height - inset * 2;
        if (left >= 0 && top >= 0 && right <= area.width && bottom <= area.height) {
          yield { crop: { left, top, right, bottom }, box, existing, enclosed: sides === 4, crossing,
            above: grid.cells[row - 1]?.[col], below: grid.cells[row + 1]?.[col],
            partial: cell.text && !existing ? cell : undefined };
        }
      }
    }
  }
}

function markRecognizedInk(ink, { width, height }, area, scale, runs) {
  const padding = Math.max(2, Math.ceil(scale * .7));
  for (const run of runs) {
    const left = Math.max(0, Math.floor((run.x - area.x) * scale) - padding);
    const top = Math.max(0, Math.floor((run.y - area.y) * scale) - padding);
    const right = Math.min(width, Math.ceil((run.x + run.width - area.x) * scale) + padding);
    const bottom = Math.min(height, Math.ceil((run.y + run.height - area.y) * scale) + padding);
    // Preserve occupied pixels for the ordinary blank and serial checks.
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const index = y * width + x;
      if (ink[index]) ink[index] = 2;
    }
  }
}

function measureInk(ink, { width, height }, crop, scale, area, uncovered) {
  const left = Math.max(0, Math.ceil(crop.left * scale)), right = Math.min(width, Math.floor(crop.right * scale));
  const top = Math.max(0, Math.ceil(crop.top * scale)), bottom = Math.min(height, Math.floor(crop.bottom * scale));
  const inset = Math.ceil(scale * 1.5);
  let x0 = right, x1 = left, y0 = bottom, y1 = top, count = 0, inner = 0, total = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const pixel = ink[y * width + x];
    if (!pixel) continue;
    total++;
    if (uncovered && pixel !== 1) continue;
    x0 = Math.min(x, x0);
    x1 = Math.max(x, x1);
    y0 = Math.min(y, y0);
    y1 = Math.max(y, y1);
    count++;
    if (x >= left + inset && x < right - inset && y >= top + inset && y < bottom - inset) inner++;
  }
  if (!count) return undefined;
  const isolated = x0 > left && x1 < right - 1 && y0 > top && y1 < bottom - 1;
  return { count, total, inner, isolated, pixels: (right - left) * (bottom - top),
    box: { x: area.x + x0 / scale, y: area.y + y0 / scale, width: (x1 - x0 + 1) / scale, height: (y1 - y0 + 1) / scale } };
}

function cropInk(ink, source, crop, scale, area, uncovered = false) {
  const measured = measureInk(ink, source, crop, scale, area, uncovered);
  if (!measured) return undefined;
  const { count, pixels, inner, isolated, box } = measured;
  const minimum = Math.max(10, scale * scale * 3);
  // Strong ink inside the cell can be reviewed even when its bounds touch an inset edge.
  if (count < minimum || count > pixels * .48 || box.height < 2.5 || !isolated && inner < minimum) return undefined;
  return measured;
}

function uncoveredGlyphInk(ink, source, { x, y, width, height }, scale, area) {
  const left = x - area.x, top = y - area.y;
  const measured = measureInk(ink, source, { left, top, right: left + width, bottom: top + height }, scale, area, true);
  if (measured && measured.count >= Math.max(4, scale * scale) && measured.count >= measured.total * .7) return measured.box;
  return undefined;
}

function readCellRun(result, area, ink) {
  const text = removeRecognizedCjkSpacing(result?.text?.trim() ?? '').replace(/^(\d{1,3})\s+([.．、])$/u, '$1$2');
  if (!/[\p{L}\p{N}]/u.test(text) || /\n/u.test(text)) return null;
  const words = scanWords(result.blocks, { x: area.x + result.origin.x, y: area.y + result.origin.y }, result.scale);
  if (!words.length || words.some(({ line }) => line !== words[0].line) ||
      words.map((word) => word.text).join('').replace(/\s+/gu, '') !== text.replace(/\s+/gu, '')) return null;
  const left = Math.min(...words.map((word) => word.x)), top = Math.min(...words.map((word) => word.y));
  const right = Math.max(...words.map((word) => word.x + word.width));
  const bottom = Math.max(...words.map((word) => word.y + word.height));
  const slack = Math.max(1.3, ink.height * .25);
  if (Math.abs(left - ink.x) > slack || Math.abs(top - ink.y) > slack ||
      Math.abs(right - ink.x - ink.width) > slack || Math.abs(bottom - ink.y - ink.height) > slack) return null;
  return { ...words[0], x: left, y: top, width: right - left, height: bottom - top, text,
    confidence: Math.min(result.confidence, ...words.map((word) => word.confidence)) };
}

export async function rereadScanCells(engine, { blob, scale }, area, plans, detectionScale, runs, signal) {
  const unread = [];
  const replacements = new Map();
  const additions = [];
  let lastLine = runs.reduce((last, word) => Math.max(last, word.line), -1);
  let readsLeft = maxCellReads;
  let canConfirm = ['chi_sim+eng', 'chi_tra+eng'].includes(engine.language);
  let source, canvas, ink, marked;
  const partials = [], labels = [];

  function readCrop(crop, options) {
    readsLeft--;
    return readOcrCrop(engine, source, canvas, crop, scale, signal, { blocks: true, ...options }).catch(() => {
      signal.throwIfAborted();
      if (options?.english) canConfirm = false;
      else readsLeft = 0;
      return null;
    });
  }

  try {
    for (const { crop, box, existing, enclosed, crossing, partial, above, below } of scanCellCandidates(plans, runs, area, detectionScale)) {
      signal.throwIfAborted();
      if ((existing || partial) && !readsLeft) continue;
      if (!source) {
        source = await createImageBitmap(blob);
        canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        const context = canvas.getContext('2d');
        context.drawImage(source, 0, 0);
        const { data } = context.getImageData(0, 0, source.width, source.height);
        ink = inkMask(rasterGray(data, source.width, source.height), source.width, source.height);
      }
      if (partial && !marked) {
        markRecognizedInk(ink, source, area, scale, runs);
        marked = true;
      }
      if (enclosed && partial && ['chi_sim+eng', 'chi_tra+eng'].includes(engine.language) && labels.length < maxCellReads / 2) {
        const original = uncertainScanLabel(partial, above, below);
        if (original) labels.push({ crop, box, original });
      }
      const cropEvidence = cropInk(ink, source, crop, scale, area, Boolean(partial));
      if (!cropEvidence) continue;
      const { box: evidence, isolated } = cropEvidence;
      if (existing && evidence.x + evidence.width <= existing.x + existing.width + .5 ||
          crossing.some((run) => overlapArea(evidence, run) > 0)) continue;
      if (partial) {
        const average = partial.sourceRuns.reduce((sum, { run }) => sum + run.height, 0) / partial.sourceRuns.length;
        const score = cropEvidence.count / (Math.max(average, 6) * scale) ** 2;
        if (partials.length < maxCellReads || score > partials.at(-1).score) {
          partials.push({ crop, box, partial, score, evidence });
          partials.sort((a, b) => b.score - a.score);
          if (partials.length > maxCellReads) partials.pop();
        }
        continue;
      }
      if (!existing) unread.push(evidence);
      // Only a fully measured cell can supply text automatically.
      if (!enclosed || !isolated || !readsLeft) continue;
      const result = await readCrop(crop);
      const recovered = readCellRun(result, area, evidence);
      if (!recovered) continue;
      if (existing && !(serial.test(recovered.text) && recovered.text.slice(0, -1) === existing.text &&
          /[.．、]$/u.test(recovered.text))) continue;
      const isSerial = serial.test(recovered.text);
      if (isSerial && !(recovered.confidence >= 76) && canConfirm && readsLeft) {
        // A low-confidence mark has to agree with a separate model on the same pixels.
        const confirmation = await readCrop(crop, { english: true });
        const checked = readCellRun(confirmation, area, evidence);
        if (checked?.text === recovered.text && checked.confidence >= 88) recovered.confidence = checked.confidence;
      }
      if (!(recovered.confidence >= (isSerial ? 76 : 88))) continue;
      if (existing) replacements.set(existing, { ...recovered, line: existing.line });
      else {
        additions.push({ ...recovered, line: ++lastLine });
        unread.pop();
      }
    }
    // Existing blank and serial recovery uses the budget before suggestions.
    for (const { crop, box, partial, evidence } of partials) {
      signal.throwIfAborted();
      if (!readsLeft) break;
      const result = await readCrop(crop, { segmentation: '6' });
      const uncoveredInk = (glyph) => uncoveredGlyphInk(ink, source, glyph, scale, area);
      const suggestion = scanCellSuggestion(result, area, partial, box, uncoveredInk);
      if (suggestion) { unread.push(suggestion); continue; }
      const fragment = overlappingScanFragment(partial);
      if (fragment === -1) continue;
      const repeat = readsLeft ? await readCrop(crop, { segmentation: '6', sample: 1.2 }) : null;
      const correction = scanCellCorrection({ first: result, repeat, area, cell: partial, cellBox: box, fragment, uncoveredInk });
      unread.push(correction ?? { ...evidence, original: partial.text });
    }
    for (const { crop, box, original } of labels) {
      signal.throwIfAborted();
      if (readsLeft < 2) break;
      const first = rereadScanLabel(await readCrop(crop, { segmentation: '6', sample: .8 }), area, box, original);
      if (!first || !readsLeft) continue;
      const second = rereadScanLabel(await readCrop(crop, { segmentation: '6', sample: 1.1 }), area, box, original);
      // Keep the original confidence so the review queue still includes this cell.
      if (second?.text === first.text) replacements.set(original.label, first);
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    source?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
  const words = replacements.size || additions.length ? [...runs.map((run) => replacements.get(run) ?? run), ...additions] : runs;
  return { words, unread };
}
