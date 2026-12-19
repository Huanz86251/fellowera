import { AnnotationMode, Util } from 'pdfjs-dist';
import { createWorkerClient } from '../data/client.js';
import { pagePng, paintPage, recognitionRaster } from './engine.js';
import { pageRunLimit, pageTextLimit } from './layout.js';
import { openRecognition, recognitionAssets, scanWords } from './ocr.js';
import { hideSelectableText, readSelectableText } from './searchable-regions.js';
import { overlapArea } from './viewport.js';
export { scanWords } from './ocr.js';
import { alignedTableSuggestions, runInTableArea, tableColumnLimit, tableContainsBox, tableGrid, tablePageLimit, tableRegionLimit, tableRowLimit, trimBlankTableTail } from './table-grid.js';
import { rereadScanCells } from './table-scan-cells.js';

const fullPage = { x: 0, y: 0, width: 1, height: 1 };

export async function tablePagePreview(reader, number, signal) {
  const page = await reader.page(number);
  signal.throwIfAborted();
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = Math.min(1.5, 900 / width, 1380 / height);
  const canvas = document.createElement('canvas');
  try { return await pagePng(page, canvas, scale, signal); }
  finally { canvas.width = 0; canvas.height = 0; }
}

function pageArea(box, view) {
  return { x: box.x * view.width, y: box.y * view.height, width: box.width * view.width, height: box.height * view.height };
}

export function relativeArea(box, view) {
  return { x: box.x / view.width, y: box.y / view.height, width: box.width / view.width, height: box.height / view.height };
}

export function openPdfTableDetection(signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./table-rules.worker.js', import.meta.url), { type: 'module' }));
  const close = () => { signal.removeEventListener('abort', close); worker.close(); };
  signal.addEventListener('abort', close, { once: true });
  return {
    close,
    read(canvas, scale, { multiple = false, reviewRegions } = {}) {
      signal.throwIfAborted();
      const { width, height } = canvas;
      const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      return worker.call(multiple ? 'areas' : 'rules', { pixels, width, height, scale, reviewRegions }, null, [pixels.buffer]);
    },
  };
}

async function locateRules(detector, page, selection, scale, signal, { multiple, reviewRuns } = {}) {
  const canvas = document.createElement('canvas');
  try {
    await paintPage(page, canvas, scale, 1, signal, undefined, 'display', AnnotationMode.ENABLE, undefined, selection);
    const reviewRegions = reviewRuns?.map(({ x, y, width, height }) => ({
      x: (x - selection.x) * scale, y: (y - selection.y) * scale, width: width * scale, height: height * scale,
    }));
    return await detector.read(canvas, scale, { multiple, reviewRegions });
  } finally { canvas.width = 0; canvas.height = 0; }
}

function selectionRules({ columns, rows, mergeSuggestions }, selection, scale, area, runs) {
  function guides(stops, offset, length, origins) {
    const edges = stops.map((edge) => offset + edge / scale);
    const low = origins.reduce((min, point) => Math.min(point, min), Infinity);
    const high = origins.reduce((max, point) => Math.max(point, max), -Infinity);
    const margin = 1.5;
    const first = low + margin < edges[0] ? 0 : 1;
    const last = high - margin > edges.at(-1) ? edges.length : edges.length - 1;
    const values = edges.slice(first, last).map((edge) => edge / length).filter((edge) => edge > .003 && edge < .997);
    const tolerance = 3 / scale;
    const complete = first === 1 && last === edges.length - 1 && values.length === edges.length - 2 &&
      edges[0] >= -tolerance && edges.at(-1) <= length + tolerance;
    return { values, complete };
  }
  const x = guides(columns, selection.x - area.x, area.width, runs.map((run) => run.x + run.width * .5 - area.x));
  const y = guides(rows, selection.y - area.y, area.height, runs.map((run) => run.y + run.height * .6 - area.y));
  return { columns: x.values, rows: y.values, ...(x.complete && y.complete && mergeSuggestions?.length && { mergeSuggestions }) };
}

export function ruledTableArea(result, selection, scale) {
  const { columns, rows } = result;
  const [startX, startY] = [columns[0], rows[0]];
  const [width, height] = [columns.at(-1) - startX, rows.at(-1) - startY];
  const area = { x: selection.x + startX / scale, y: selection.y + startY / scale, width: width / scale, height: height / scale };
  const inner = (lines, origin, length) => lines.slice(1, -1).map((value) => (value - origin) / length);
  return { area, rules: { columns: inner(columns, startX, width), rows: inner(rows, startY, height) } };
}

function nativeRun(item, view) {
  const text = item.str?.trim();
  if (!text) return null;
  const [a, b, c, d, x, baseline] = Util.transform(view.transform, item.transform);
  const width = Math.abs(item.width * view.userUnit);
  const height = Math.hypot(c, d);
  if (![x, baseline, width, height].every(Number.isFinite) || !height) return null;
  return { x, y: baseline - height * .78, width, height, text, rtl: item.dir === 'rtl',
    spaceBefore: /^\s/u.test(item.str), spaceAfter: /\s$/u.test(item.str), unsupported: a <= 0 || Math.abs(b) > a * .17 || item.dir === 'ttb' };
}

export function recoverRuledTables(areas, view, scale, runs, reserved = [], partsForCell) {
  const page = pageArea(fullPage, view);
  const used = new Set();
  const tables = [];
  const reviewAreas = [];
  let review = false;
  let lowConfidence = false;
  for (const found of areas) {
    const { area, rules } = ruledTableArea(found, page, scale);
    if (reserved.some((box) => overlapArea(area, box) >= Math.min(area.width * area.height, box.width * box.height) * .7)) continue;
    const inside = runs.filter((run) => runInTableArea(run, area));
    if (!inside.length) continue;
    if (found.columns.length < 3 || found.rows.length < 3 || inside.some((run) => run.unsupported || used.has(run.item ?? run))) {
      review = true;
      continue;
    }
    try {
      const grid = tableGrid({ area, runs: inside, rules }, undefined, { retainRuns: Boolean(partsForCell) });
      if (grid.cells.flat().filter((cell) => cell.text).length < 4) {
        review = true;
        continue;
      }
      reviewAreas.push({ area, rows: grid.cells.length, columns: grid.columns.length + 1 });
      if (grid.cells.some((row) => row.some((cell) => cell.crossing))) {
        review = true;
        continue;
      }
      const rows = grid.cells.map((row) => row.map((cell) => cell.text));
      const rowParts = partsForCell && grid.cells.map((row) => row.map(partsForCell));
      tables.push({ kind: 'table', area, columns: [0, ...grid.columns, 1], rows,
        ...(rowParts?.some((row) => row.some(Boolean)) && { rowParts }) });
      lowConfidence ||= grid.cells.some((row) => row.some((cell) => cell.low));
      for (const run of inside) used.add(run.item ?? run);
    } catch { review = true; }
  }
  return { tables, used, review, lowConfidence, reviewAreas };
}

export function nativeTableRuns(items, view) {
  return items.flatMap((item) => {
    const run = nativeRun(item, view);
    return run ? [{ ...run, item }] : [];
  });
}

export function nativeRuledTables(areas, view, scale, items, reserved, partsForCell) {
  return recoverRuledTables(areas, view, scale, nativeTableRuns(items, view), reserved, partsForCell);
}

export function bindNativeTableRuns(input, sourceRuns) {
  const { area, runs } = input;
  const current = sourceRuns.filter((run) => runInTableArea(run, area));
  if (current.length !== runs.length || current.some((run) => run.unsupported ||
    run.x < area.x - .75 || run.x + run.width > area.x + area.width + .75)) return null;
  const identity = ({ x, y, width, height, text }) => JSON.stringify([x, y, width, height, text]);
  const available = new Map();
  for (const run of current) {
    const key = identity(run);
    if (!available.has(key)) available.set(key, []);
    available.get(key).push(run.item);
  }
  const bindings = new Map();
  for (const run of runs) {
    const item = available.get(identity(run))?.pop();
    if (!item) return null;
    bindings.set(run, item);
  }
  return bindings;
}

async function nativeRuns(page, view, areas, signal, allowLimit = false) {
  const stream = page.streamTextContent({ disableNormalization: true }).getReader();
  const stop = () => { void stream.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  const runs = [];
  const ignored = [];
  let units = 0;
  try {
    for (;;) {
      const chunk = await stream.read();
      signal.throwIfAborted();
      if (chunk.done) return { runs, ignored };
      for (const item of chunk.value.items) {
        const run = nativeRun(item, view);
        if (!run) continue;
        if (!areas.some((area) => runInTableArea(run, area))) continue;
        units += run.text.length;
        if (units > pageTextLimit || runs.length + ignored.length >= pageRunLimit) {
          if (allowLimit) return null;
          throw new Error('The selected areas contain too much selectable text. Try a smaller selection.');
        }
        (run.unsupported ? ignored : runs).push(run);
      }
    }
  } finally { signal.removeEventListener('abort', stop); stop(); }
}

function alignedPlans(native, selection, reserved) {
  return alignedTableSuggestions([...native.runs, ...native.ignored], selection, reserved);
}

export async function suggestPdfTables(reader, number, reserved, signal) {
  const page = await reader.page(number);
  signal.throwIfAborted();
  const view = page.getViewport({ scale: 1 });
  const selection = pageArea(fullPage, view);
  const native = await nativeRuns(page, view, [selection], signal, true);
  if (!native) return { tables: [], limited: true };
  const suggestions = alignedPlans(native, selection, reserved);
  const tables = suggestions.slice(0, tableRegionLimit).map(({ input, grid }, index) => ({
    id: 'suggestion-' + (index + 1), table: index + 1, box: relativeArea(input.area, view), input, grid,
  }));
  return { tables, limited: suggestions.length > tables.length };
}

export function clearRulingInk(canvas, scale, strokes, detectionScale, selection, area) {
  const context = canvas.getContext('2d');
  const x = (at) => (selection.x - area.x + at / detectionScale) * scale;
  const y = (at) => (selection.y - area.y + at / detectionScale) * scale;
  context.strokeStyle = '#fff';
  context.lineCap = 'round';
  function cover(edge, fromX, fromY, toX, toY) {
    context.beginPath();
    context.lineWidth = (edge.thickness + 2) * scale / detectionScale;
    context.moveTo(fromX, fromY);
    context.lineTo(toX, toY);
    context.stroke();
  }
  for (const edge of strokes.horizontal) cover(edge, x(edge.start), y(edge.at), x(edge.end), y(edge.at));
  for (const edge of strokes.vertical) cover(edge, x(edge.at), y(edge.start), x(edge.at), y(edge.end));
}

function detectionScale({ width, height }) {
  return Math.min(2.4, Math.sqrt(1_950_000 / (width * height)), 3200 / Math.max(width, height));
}

export function refineRuledScanWords(recognition, raster, runs, { area, selection = area, scale, rulings }, signal) {
  const plans = rulings.map((grid) => ({ ...ruledTableArea(grid, selection, scale), rulings: grid }));
  return rereadScanCells(recognition, raster, area, plans, scale, runs, signal);
}

export async function recognizeTableWords(page, recognition, signal, { area, selection = area, scale, rulings, masks }) {
  const raster = await recognitionRaster(page, document.createElement('canvas'), signal, {
    area, annotationMode: masks ? AnnotationMode.DISABLE : AnnotationMode.ENABLE,
    prepareCanvas(canvas, rasterScale) {
      if (masks?.length) hideSelectableText(canvas, rasterScale, area, masks);
      if (rulings) clearRulingInk(canvas, rasterScale, rulings.strokes, scale, selection, area);
    },
  });
  const output = await recognition.read(await raster.blob.arrayBuffer(), { output: { blocks: true }, options: { tessedit_pageseg_mode: '11' } });
  const runs = scanWords(output.blocks, area, raster.scale).filter((run) => runInTableArea(run, area));
  return rulings ? refineRuledScanWords(recognition, raster, runs, { area, selection, scale, rulings: [rulings] }, signal) : { words: runs, unread: [] };
}

function reviewCapture(area, view) {
  const padding = 5;
  const x = Math.max(0, area.x - padding);
  const y = Math.max(0, area.y - padding);
  return { x, y, width: Math.min(view.width, area.x + area.width + padding) - x,
    height: Math.min(view.height, area.y + area.height + padding) - y };
}

async function tablePlans(detector, page, view, choices, signal, reviewMerges) {
  const manual = Array.isArray(choices) ? choices : choices ? [choices] : [];
  if (manual.length) {
    return manual.map((box) => {
      const area = pageArea(box, view);
      const selection = reviewMerges ? reviewCapture(area, view) : area;
      return { area, selection, scale: detectionScale(selection), manual: true };
    });
  }
  const selection = pageArea(fullPage, view);
  const scale = detectionScale(selection);
  const found = await locateRules(detector, page, selection, scale, signal, { multiple: true });
  if (!found.length) return [{ area: selection, selection, scale }];
  // Only sufficiently divided grids compete when the page contains several components.
  // The strongest grid remains the fallback for a single narrow or sparse table.
  const divided = found.filter(({ columns, rows }) => columns.length >= 3 && rows.length >= 3);
  const regions = divided.length ? divided : found.slice(0, 1);
  return regions.map((rulings) => ({ ...ruledTableArea(rulings, selection, scale), selection, scale, rulings }))
    .sort((left, right) => left.area.y - right.area.y || left.area.x - right.area.x);
}

export async function extractPdfTables({ reader, selected, regionForPage, ocrMode, language, signal, progress,
  suggestAligned = true, retainRuns = false, reviewMerges = false, scanForPage, protectSelectable = false, trimBlankTail = false }) {
  const detector = openPdfTableDetection(signal);
  let recognition, reading;
  const results = [];
  const limited = new Set();
  let remainingCells = tablePageLimit * tableRowLimit * tableColumnLimit;
  try {
    for (const [done, number] of selected.entries()) {
      const phase = { page: number, done, total: selected.length };
      progress(phase);
      try {
        const page = await reader.page(number);
        signal.throwIfAborted();
        const view = page.getViewport({ scale: 1 });
        let masks;
        let available = await tablePlans(detector, page, view, regionForPage(number), signal, reviewMerges);
        const pageScan = ocrMode === 'always' ? undefined : scanForPage?.(number);
        let native = { runs: [], ignored: [] };
        if (ocrMode !== 'always' && !pageScan) {
          const pageWide = suggestAligned && !available[0].manual;
          const ruled = pageWide ? available.filter(({ rulings }) => rulings) : [];
          if (pageWide) {
            const selection = pageArea(fullPage, view);
            native = await nativeRuns(page, view, [selection], signal, Boolean(ruled.length));
            if (native) {
              const suggestions = alignedPlans(native, selection, ruled.map(({ area }) => area));
              if (suggestions.length) available = [...ruled, ...suggestions.map(({ input, grid }) => ({ area: input.area, grid, suggested: true }))]
                .sort((left, right) => left.area.y - right.area.y || left.area.x - right.area.x);
            }
          }
          if (!pageWide || !native) native = await nativeRuns(page, view, available.slice(0, tableRegionLimit).map(({ area }) => area), signal);
        }
        if (available.length > tableRegionLimit) limited.add(number);
        const plans = available.slice(0, tableRegionLimit);
        for (const [index, plan] of plans.entries()) {
          const { area, selection, scale, manual } = plan;
          const identity = { number, table: index + 1, id: number + ':' + (index + 1) };
          try {
            if (area.width < 10 || area.height < 10) throw new Error('Draw a region at least 10 PDF points wide and tall.');
            if (remainingCells <= 0) { limited.add(number); break; }
            let runs = (pageScan?.words ?? native.runs).filter((run) => runInTableArea(run, area));
            let unread = pageScan?.unread.filter((ink) => tableContainsBox(area, ink)) ?? [];
            let rulings = manual ? await locateRules(detector, page, selection, scale, signal,
              { reviewRuns: reviewMerges ? runs : undefined }) : plan.rulings;
            let ignored = native.ignored.filter((run) => runInTableArea(run, area)).length;
            const recognize = ocrMode === 'always' || ocrMode === 'auto' && !runs.length && !unread.length;
            if (recognize) {
              reading = { ...phase, recognizing: true, ...(plans.length > 1 && { table: identity.table }) };
              progress(reading);
              if (protectSelectable && !masks) {
                const text = await readSelectableText(page, signal, view);
                if (text.limited) throw new Error('There is too much selectable text to isolate this scan safely.');
                masks = text.masks;
              }
              recognition ??= await openRecognition(language, recognitionAssets(), signal,
                ocrLoad => progress({ ...reading, ocrLoad }));
              const scan = await recognizeTableWords(page, recognition, signal, { area, selection, scale, rulings, masks });
              runs = scan.words;
              unread = scan.unread;
              ignored = 0;
              if (manual && reviewMerges && rulings && runs.length) {
                rulings = await locateRules(detector, page, selection, scale, signal, { reviewRuns: runs });
              }
            }
            signal.throwIfAborted();
            const recognized = Boolean(pageScan) || recognize;
            const reviewedArea = trimBlankTail && manual && rulings ? trimBlankTableTail({ area, rulings, scale, runs, recognized, unread, ignored }) : area;
            const rules = manual && rulings ? selectionRules(rulings, selection, scale, reviewedArea, runs) : plan.rules;
            const input = { area: reviewedArea, runs, rules, ...(unread.length && { unread }) };
            let grid = plan.grid ?? null;
            if ((runs.length || rules && unread.length) && (!grid || retainRuns)) grid = tableGrid(input, grid?.columns, { retainRuns });
            if (grid) {
              const count = grid.cells.length * (grid.columns.length + 1);
              if (count > remainingCells) { limited.add(number); continue; }
              remainingCells -= count;
            }
            results.push({ ...identity, box: relativeArea(reviewedArea, view), input, recognized, ignored, grid, suggested: plan.suggested });
          } catch (issue) {
            signal.throwIfAborted();
            results.push({ ...identity, box: relativeArea(area, view), error: issue.message });
          }
        }
      } catch (issue) {
        signal.throwIfAborted();
        results.push({ number, table: 1, id: number + ':1', error: issue.message });
      }
    }
    return { results, limited: [...limited] };
  } finally {
    recognition?.close();
    detector.close();
  }
}
