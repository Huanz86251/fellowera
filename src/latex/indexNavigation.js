import { readPrintedPage } from '../pdf/text-accents.js';
import { pdfTopLeftPoint } from '../pdf/viewport.js';
import { plainText, sourcePoint } from './authoring.js';
import { indexReviewSources } from './indexAuthoring.js';
import { printedTextBox, printedTextKey, printedTextRuns } from './printedText.js';
import { pdfLinePlaces } from './synctex.js';

const indexRow = /^\s*\\(item|subitem|subsubitem)(?![A-Za-z@])(.*)$/;
const indexBreak = /^\s*\\(?:indexspace\b|end\s*\{theindex\})/;
const decoder = new TextDecoder();

function comparableSource(value) {
  return value.replace(/(\\[A-Za-z@]+)\s+(?=\{)/g, '$1').replace(/\s+/g, ' ').trim();
}

function afterPrefix(code, prefix) {
  if (!code.startsWith(prefix)) return null;
  const rest = code.slice(prefix.length);
  if (/\\[A-Za-z@]+$/.test(prefix) && /^[A-Za-z@]/.test(rest)) return null;
  return rest.trimStart();
}

// A word such as "civil" uses only Roman digits but is not a page number.
const romanPage = /^(?=[ivxlcdm])m*(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;
function pageLabel(page) {
  return page.trim().split(/[.:-]/).every(part => /^(?:\d+|[a-z])$/i.test(part) || romanPage.test(part));
}

function rowReferences(code, term, delimiter, parent = false) {
  if (code === null) return null;
  if (parent && code === comparableSource(term)) return '';
  if (!delimiter?.trim()) return null;
  const raw = afterPrefix(code, comparableSource(term + delimiter));
  if (!raw) return null;
  const printable = raw.replace(/\\hyperpage\s*\{([^{}]+)\}/g, '$1').replace(/~/g, ' ');
  const references = plainText(printable)?.trim();
  if (!references) return null;
  // The delimiter can also be part of a longer term or parent. Require the
  // entire suffix to be page labels, including compound ranges like A-1--A-3.
  for (const reference of references.split(/[,;]/)) {
    const range = reference.split(/--|[–—]/);
    if (range.length > 2 || !range.every(pageLabel)) return null;
  }
  return references;
}

function* indexRows(source, { leaders, breaks }) {
  const separator = breaks.map(comparableSource);
  const boundaries = (line) => indexRow.test(line) || indexBreak.test(line) ||
    separator.some((prefix) => afterPrefix(comparableSource(line), prefix) !== null);
  const lines = source.split(/\r?\n/);
  let parent = null;
  for (let start = 0; start < lines.length; start++) {
    const row = indexRow.exec(lines[start]);
    if (!row) continue;
    let end = start + 1;
    while (end < lines.length && !boundaries(lines[end])) end++;
    const [, kind, label] = row;
    const text = comparableSource([label, ...lines.slice(start + 1, end)].join('\n'));
    let code = null;
    for (const declaration of leaders[kind]) {
      code = afterPrefix(text, comparableSource(declaration));
      if (code !== null) break;
    }
    if (kind === 'item') parent = code;
    yield { kind, code, parent, line: start + 1, last: end };
    start = end - 1;
  }
}

function matchIndexRow(row, entry) {
  const { delimiters } = entry.printStyle;
  const level = entry.sourceParent ? 1 : 0;
  if (row.kind !== (level ? 'subitem' : 'item') ||
    level && rowReferences(row.parent, entry.sourceParent, delimiters[0], true) === null) return null;
  const references = rowReferences(row.code, entry.sourceTerm, delimiters[level]);
  if (references === null) return null;
  const delimiter = plainText(delimiters[level].replace(/\s*\\(?:hfil|hfill|hss|quad|qquad|enspace)(?![A-Za-z@])\s*/g, ' '));
  return { line: row.line, last: row.last, references,
    visible: delimiter !== null ? entry.term + delimiter + references : null };
}

export function matchingIndexRows(source, entry) {
  return entry.printStyle ? [...indexRows(source, entry.printStyle)].map((row) => matchIndexRow(row, entry)).filter(Boolean) : [];
}

function indexRegions(records, row) {
  const boxes = [];
  for (let line = row.line; line <= row.last; line++) boxes.push(...(records.get(line) || []));
  const pages = new Map();
  for (const location of pdfLinePlaces(boxes)) {
    if (!pages.has(location.page)) pages.set(location.page, []);
    pages.get(location.page).push(location);
  }
  return pages;
}

function onGeneratedLine(box, { top, bottom, left, right }) {
  const center = (box.top + box.bottom) / 2;
  return center >= top - 2 && center <= bottom + 2 && box.right >= left - 4 && box.left <= right + 4;
}

function touchesIndexInk(box, matched) {
  const height = Math.min(box.bottom - box.top, matched.bottom - matched.top);
  const overlap = Math.min(box.bottom, matched.bottom) - Math.max(box.top, matched.top);
  const gap = Math.max(box.left - matched.right, matched.left - box.right);
  return height > 0 && overlap >= height / 2 && gap <= height / 3;
}

function hasExtraIndexInk(items, boxFor, runs, boxes, regions) {
  // A single printed page label can occupy several text items when its font changes.
  const used = new Set(runs);
  const anchored = regions.filter((region) => boxes.some((box) => onGeneratedLine(box, region)));
  return items.some((item) => {
    if (used.has(item) || !item.str?.trim()) return false;
    const box = boxFor(item);
    return box && (anchored.some((region) => onGeneratedLine(box, region)) ||
      boxes.some((matched) => touchesIndexInk(box, matched)));
  });
}

function printedIndexReferences(items, runs, references) {
  const first = items.indexOf(runs[0]);
  const last = items.indexOf(runs.at(-1), first);
  const text = items.slice(first, last + 1).map(({ str, hasEOL }) => (str || '') + (hasEOL ? ' ' : '')).join('');
  const key = printedTextKey(references);
  const characters = Array.from(text);
  let start = characters.length;
  let length = 0;
  while (start > 0 && length < key.length) length += printedTextKey(characters[--start]).length;
  const label = characters.slice(start).join('').trim().replace(/\s+/gu, ' ');
  return printedTextKey(label) === key ? label : references;
}

function locationsOnPage(page, { items, boxFor }, row, regions) {
  const phrase = printedTextKey(row.visible);
  if (!phrase) return [];
  const direct = printedTextRuns(items, phrase, { wholeItems: true });
  const recovered = printedTextRuns(items, phrase, { wholeItems: true, joinHyphens: true });
  if (!direct || !recovered) return [];
  const found = [];
  for (const runs of [...direct, ...recovered]) {
    const boxes = runs.map(boxFor);
    if (!boxes.every((box) => box && regions.some((region) => onGeneratedLine(box, region))) ||
      hasExtraIndexInk(items, boxFor, runs, boxes, regions)) continue;
    const ink = pdfLinePlaces(boxes.map((box) => ({ ...box, page })));
    const start = ink.findIndex((part) => part.left <= boxes[0].left && part.right >= boxes[0].right &&
      part.top <= boxes[0].top && part.bottom >= boxes[0].bottom);
    if (start > 0) ink.unshift(...ink.splice(start, 1));
    found.push({ page, references: printedIndexReferences(items, runs, row.references), ink,
      left: Math.min(...boxes.map(({ left }) => left)), top: Math.min(...boxes.map(({ top }) => top)),
      right: Math.max(...boxes.map(({ right }) => right)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) });
  }
  return found;
}

async function pageIndexText(page) {
  const { items, styles } = await readPrintedPage(page);
  const view = page.getViewport({ scale: 1 });
  const boxes = new Map();
  return { items, boxFor(item) {
    if (!boxes.has(item)) boxes.set(item, printedTextBox(item, view, styles[item.fontName]));
    return boxes.get(item);
  } };
}

export async function printedIndexLocations(build, entry, reader, signal) {
  const output = build.indexes?.[entry.path];
  const records = build.map?.generatedLines?.get(entry.path);
  if (!output || output.length > 4 * 1024 * 1024 || !records) return [];
  const rows = matchingIndexRows(typeof output === 'string' ? output : decoder.decode(output), entry)
    .filter(({ visible }) => visible);
  if (rows.length > 60) return [];
  const matches = new Map();
  const pages = new Map();
  for (const row of rows) {
    for (const [page, regions] of indexRegions(records, row)) {
      signal.throwIfAborted();
      if (!pages.has(page)) {
        if (pages.size >= 32) return [];
        pages.set(page, await pageIndexText(await reader.page(page)));
      }
      signal.throwIfAborted();
      for (const location of locationsOnPage(page, pages.get(page), row, regions)) {
        const key = [page, location.left, location.top, location.right, location.bottom].join(':');
        matches.set(key, location);
      }
    }
  }
  return [...matches.values()].sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left);
}

export async function reviewPrintedIndex(build, reader, { page, quote, rectangles }, signal) {
  if (!rectangles?.length || !quote || !build.map?.generatedLines?.size) return null;
  const outputs = [...build.map.generatedLines].filter(([path, lines]) =>
    path.endsWith('.ind') && build.indexes?.[path]?.length <= 4 * 1024 * 1024 &&
    [...lines.values()].some((boxes) => boxes.some((box) => box.page === page)));
  if (!outputs.length) return null;

  const pdfPage = await reader.page(page);
  const view = pdfPage.getViewport({ scale: 1 });
  const selected = rectangles.map(([x0, y0, x1, y1]) => {
    const start = pdfTopLeftPoint(view, x0, y1), end = pdfTopLeftPoint(view, x1, y0);
    return { left: start.x, top: start.y, right: end.x, bottom: end.y };
  });
  const nearby = new Map(outputs.filter(([, lines]) => [...lines.values()].some((boxes) =>
    boxes.some((box) => box.page === page && selected.some((rect) => onGeneratedLine(rect, box))))));
  if (!nearby.size) return null;
  const unresolved = { status: 'unconfirmed', page };
  if (Object.values(build.project.files).reduce((size, value) =>
    size + (typeof value === 'string' ? value.length : 0), 0) > 4 * 1024 * 1024) return unresolved;
  const indexes = indexReviewSources(build.project, nearby);
  if (!indexes.length) return unresolved;
  const printed = await pageIndexText(pdfPage);
  signal.throwIfAborted();
  const phrase = printedTextKey(quote);
  const matches = new Map();
  for (const { path, name, printStyle, entries } of indexes) {
    const output = build.indexes[path];
    const source = typeof output === 'string' ? output : decoder.decode(output);
    for (const row of indexRows(source, printStyle)) {
      const regions = indexRegions(nearby.get(path), row).get(page);
      if (!regions?.some((box) => selected.some((rect) => onGeneratedLine(rect, box)))) continue;
      for (const entry of entries.values()) {
        const expected = matchIndexRow(row, { ...entry, printStyle });
        if (!expected?.visible || !phrase || !printedTextKey(expected.visible).includes(phrase)) continue;
        for (const location of locationsOnPage(page, printed, expected, regions)) {
          if (!selected.every((rect) => location.ink.some((box) => onGeneratedLine(rect, box)))) continue;
          matches.set(JSON.stringify([path, row.line, entry.sourceTerm, entry.sourceParent, location.left, location.top]),
            { name, ...entry, references: location.references });
        }
      }
    }
  }
  if (matches.size !== 1) return unresolved;
  const [{ name, term, parent, references, markers }] = matches.values();
  const candidates = markers.slice(0, 12).map(({ path, from, to }) => {
    const text = build.project.files[path];
    return { path, from, to, line: sourcePoint(text, from).line, text: text.slice(from, to), status: 'candidate' };
  });
  return { status: 'verified-print', name, term, parent, page, references, candidateCount: markers.length, candidates };
}
