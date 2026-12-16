import { pageDestinationOf } from '@embedpdf/engine-core';
import { headingCountLimit, headingLevel, headingLevelLimit, headingLineBounds, headingLocation, headingTitleLimit } from './heading-bookmarks.js';
import { readingLineText } from './layout.js';
import { matchingPdfPageLabels } from './page-label-navigation.js';
import { overlapArea, viewportBox } from './viewport.js';

export const printedPageRowLimit = 160;
const decimal = '[\\p{Nd}]{1,6}';
const roman = /^(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/iu;
const prefixed = new RegExp('^[\\p{L}\\p{Nd}]{1,12}[-‐‑–]\\s*' + decimal + '$', 'u');
const arabic = new RegExp('^' + decimal + '$', 'u');
const rangeSplit = /\s*[–—]\s*|\s+-\s+/u;
const leaderRun = /^(?:\s*[.．·…‥_]){3,}\s*$/u;
const leaderLine = /^(.+?)\s*(?:[.．·…‥_]\s*){3,}(.+)$/u;
const columnText = /^(.+?)\s{2,}(\S.*)$/u;
const contentsHeading = /^(?:(?:table of )?contents|table des matières|inhaltsverzeichnis|índice|目录|目次)(?:\s*[(（]?(?:continued|cont\.?|suite|fortsetzung|续)[)）]?)?$/iu;
const textFold = (value) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

export function printedFolioNumber(value) {
  const text = value.normalize('NFKC').trim()
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x6f0));
  return /^\d{1,6}$/u.test(text) ? Number(text) : null;
}

function isLabel(value) {
  return arabic.test(value) || roman.test(value) || prefixed.test(value);
}

function rangeFolio(value) {
  const parts = value.split(rangeSplit);
  if (parts.length === 2 && parts.every(isLabel)) return parts[0];
  const numericRange = /^(\p{Nd}{1,6})-(\p{Nd}{1,6})$/u.exec(value);
  return numericRange?.[1];
}

function folio(value) {
  const text = value.normalize('NFKC').trim().replace(/^(?:p\.?|page)\s+/iu, '');
  return isLabel(text) || rangeFolio(text) ? text : null;
}

function rowsOnLine(line) {
  const rows = [];
  let parts = [];
  function add(title, reference, start, end, leaders) {
    if (!reference || !/\p{L}/u.test(title) || contentsHeading.test(title) || title.length > headingTitleLimit) return;
    rows.push({ title, reference, x: start, right: end, y: line.y, size: line.size, leaders });
  }
  for (const run of (line.runs ?? []).slice(0, 512)) {
    const text = run.text.slice(0, headingTitleLimit * 3);
    const inline = leaderLine.exec(text) ?? columnText.exec(text);
    const inlineFolio = inline && folio(inline[2]);
    if (inlineFolio) {
      const leader = leaderLine.test(text);
      if (parts.length && inline[1].trim() && run.x - parts.at(-1).right > run.size * 2.5) parts = [];
      const title = readingLineText([...parts, { ...run, text: inline[1].trim() }]);
      add(title, inlineFolio, parts[0]?.x ?? run.x, run.right, leader);
      parts = [];
      continue;
    }
    const reference = folio(text);
    const previous = parts.at(-1);
    const hasLeaders = parts.some((part) => leaderRun.test(part.text));
    if (reference && previous && (hasLeaders || run.x - previous.right >= run.size * 1.55)) {
      const title = readingLineText(parts.filter((part) => !leaderRun.test(part.text))).replace(/[.．·…‥_]{3,}\s*$/u, '').trim();
      add(title, reference, parts[0].x, run.right, hasLeaders);
      parts = [];
    } else parts.push(run);
  }
  return rows;
}

function continuation(row, preceding, lineIndex, columnLeft, columnRight) {
  let currentY = row.y;
  const text = [];
  let left = row.x;
  for (let index = lineIndex - 1; index >= 0 && index >= lineIndex - 3; index--) {
    const line = preceding[index];
    if (line.y <= currentY || line.y - currentY > row.size * 1.48 ||
      Math.abs(line.size - row.size) > row.size * .2) break;
    const runs = line.runs?.filter((run) => run.x >= columnLeft && run.x < columnRight) ?? [];
    if (!runs.length || rowsOnLine({ ...line, runs }).length || runs.some((run) => leaderRun.test(run.text))) break;
    const title = readingLineText(runs);
    if (!/\p{L}/u.test(title) || contentsHeading.test(title) || /[.!?。！？]$/u.test(title) ||
      title.length + row.title.length + text.join(' ').length >= headingTitleLimit ||
      runs[0].x > row.x + row.size || runs[0].x < row.x - row.size * 2.8) break;
    left = Math.min(left, runs[0].x);
    currentY = line.y;
    text.unshift(title);
    if (headingLevel(title)) break;
  }
  return text.length ? { ...row, title: [...text, row.title].join(' '), x: left, topY: currentY } : row;
}

function alignedRows(rows) {
  const bands = new Map();
  for (const row of rows) {
    const key = Math.round(row.right / 16);
    const values = bands.get(key);
    if (values) values.push(row);
    else bands.set(key, [row]);
  }
  return [...bands.values()].some((band) => band.length >= 3 && band.some((row) => headingLevel(row.title)));
}

export function printedContentsRows(lines, view, unrotated, continued = false) {
  const heading = lines.some(({ text, y }) => y >= view.height * .62 && contentsHeading.test(textFold(text)));
  const rows = [];
  let split = 0;
  for (const [index, line] of lines.entries()) {
    if (line.vertical || line.y < view.height * .045 || line.y > view.height * .975) continue;
    const entries = rowsOnLine(line);
    if (entries.length === 2 && entries[0].right < entries[1].x) split = (entries[0].right + entries[1].x) / 2;
    rows.push(...entries.map((entry) => ({ ...entry, index })));
    if (rows.length > printedPageRowLimit) break;
  }
  const strong = rows.filter(({ leaders }) => leaders).length;
  if (!(heading ? rows.length > 0 : strong >= 2 || continued && rows.length >= 2 && alignedRows(rows))) return [];
  const entries = rows.slice(0, printedPageRowLimit).map((row) => {
    const lane = split > 0 && row.x >= split ? 1 : 0;
    return { ...continuation(row, lines, row.index, lane ? split : 0, lane || !split ? view.width : split), lane };
  }).sort((a, b) => a.lane - b.lane || a.index - b.index);
  const indents = [0, 1].map((lane) => {
    const stops = [];
    for (const { x, size } of entries.filter((entry) => entry.lane === lane).sort((a, b) => a.x - b.x)) {
      if (!stops.length || x - stops.at(-1) >= size * 1.16) stops.push(x);
    }
    return stops;
  });
  return entries.flatMap((row) => {
    const bounds = headingLineBounds(row, view);
    if (!bounds) return [];
    const top = row.topY == null ? 0 : row.topY - row.y;
    const outline = { ...bounds, y: Math.max(0, bounds.y - top), height: bounds.height + top };
    const { box } = headingLocation(outline, view, unrotated);
    const indent = indents[row.lane].findLastIndex((x) => x <= row.x + row.size * .2);
    return [{ title: row.title, reference: row.reference, sourceBox: box, bounds,
      level: headingLevel(row.title) ?? Math.min(headingLevelLimit, Math.max(1, indent + 1)) }];
  });
}

export function printedRowLink(row, links, view) {
  const found = new Map();
  for (const { dest, areas } of links) {
    if (!dest) continue;
    for (const area of areas ?? []) {
      const box = viewportBox(view, area);
      if (!box) continue;
      const overlap = overlapArea(row.bounds, { x: box.left, y: box.top, width: box.width, height: box.height });
      const width = Math.min(row.bounds.width, box.width);
      if (overlap < width * Math.min(box.height, row.bounds.height) * .48 ||
        overlap < row.bounds.height * Math.min(12, row.bounds.width * .15)) continue;
      found.set(JSON.stringify(dest), dest);
    }
  }
  return found.size === 1 ? found.values().next().value : undefined;
}

export function printedBookmarkCandidates(entries) {
  return entries.slice(0, headingCountLimit).map(({ bounds, ...row }, index) => ({ ...row, id: 'printed:' + index, source: 'printed' }));
}

export function printedDestination(row, pages, labels, offset) {
  const available = (page) => Number.isSafeInteger(page) && page > 0 && page <= pages;
  if (available(row.pickedPage)) return { page: row.pickedPage, mapping: 'manual' };
  if (available(row.sourceLink?.page)) return { page: row.sourceLink.page, mapping: 'link' };
  const start = rangeFolio(row.reference);
  const reference = row.reference.replace(/[-‐‑–](?=\s*\p{Nd})/gu, '-');
  const exact = matchingPdfPageLabels(row.reference, labels) ?? matchingPdfPageLabels(reference, labels);
  if (offset !== null) {
    const numeric = printedFolioNumber(row.reference) ?? (start && !exact ? printedFolioNumber(start) : null);
    if (numeric !== null) {
      const page = numeric + offset;
      return available(page) ? { page, mapping: 'offset' } : { mapping: 'unresolved' };
    }
  }
  const matches = exact ?? (start && matchingPdfPageLabels(start, labels));
  if (matches?.length === 1) return { page: matches[0], mapping: 'label' };
  return { mapping: matches?.length > 1 ? 'ambiguous' : 'unresolved', choices: matches || undefined };
}

export function linkedBookmarkView(entry, page) {
  if (entry.mapping !== 'link') return undefined;
  const [, type, a, b, c, d] = entry.sourceLink.destination ?? [];
  const source = { page: page.ref };
  const coordinate = (value) => Number.isFinite(value) ? value : null;
  switch (type?.name) {
    case 'XYZ': Object.assign(source, { kind: 'xyz', left: coordinate(a), top: coordinate(b), zoom: c > 0 ? c : null }); break;
    case 'FitH': case 'FitBH': Object.assign(source, { kind: type.name === 'FitH' ? 'fitH' : 'fitBH', top: coordinate(a) }); break;
    case 'FitV': case 'FitBV': Object.assign(source, { kind: type.name === 'FitV' ? 'fitV' : 'fitBV', left: coordinate(a) }); break;
    case 'FitR': if (![a, b, c, d].every(Number.isFinite) || a >= c || b >= d) return undefined;
      Object.assign(source, { kind: 'fitR', left: a, bottom: b, right: c, top: d }); break;
    case 'FitB': source.kind = 'fitB'; break;
    case 'Fit': source.kind = 'fit'; break;
    default: return undefined;
  }
  const { page: pageRef, ...destination } = pageDestinationOf(source, page.pdfCropBox);
  return destination;
}
