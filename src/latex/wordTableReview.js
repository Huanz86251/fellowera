import { readPrintedPage } from '../pdf/text-accents.js';
import { nativeTable } from './nativeTables.js';
import { printedTextBox, printedTextKey, printedTextRuns } from './printedText.js';
import { lineAt, lineOffsets } from './reviewProposal.js';
import { pdfLineRegions } from './synctex.js';

export function wordTableReviewRows(source, cells) {
  const path = 'table.tex';
  const from = source.search(/\\begin\{(?:tabular|longtable)\}/u);
  const offsets = lineOffsets(source);
  const table = from >= 0 && nativeTable({ [path]: source }, { path, line: lineAt(offsets, from), from });
  if (!table) return [];
  const rows = table.rows.filter(({ part }) => !part || part === 'first-head' || part === 'body');
  const heading = table.rows.filter(({ part }) => part === 'head');
  if (rows.length !== cells.length || heading.length !== rows.filter(({ part }) => part === 'first-head').length) return [];
  function lines(row) {
    return { first: lineAt(offsets, row.from), last: lineAt(offsets, row.to - 1) };
  }
  return rows.map((row, index) => ({ cells: cells[index],
    lines: [lines(row), ...(row.part === 'first-head' ? [lines(heading[index])] : [])] }));
}

export function wordWidthIssue(plan, issues) {
  let strongest = null;
  let points = 1;
  for (const issue of issues ?? []) {
    if (issue.path !== plan.path) continue;
    const excess = /^Overfull \\hbox \(([\d.]+)pt too wide\)/.exec(issue.message);
    if (!excess || Number(excess[1]) <= points) continue;
    const table = plan.tables.findIndex(({ line, last }) => line <= issue.line && issue.line <= last);
    if (table < 0) continue;
    const item = plan.tables[table];
    const row = item.reviewRows?.findIndex(({ lines }) => lines.some(({ first, last }) =>
      item.line + first - 1 <= issue.line && issue.line <= item.line + last - 1)) ?? -1;
    const cells = row < 0 || !issue.boxText ? [] : item.reviewRows[row].cells.filter(({ text }) =>
      printedTextKey(text) === printedTextKey(issue.boxText));
    const anchor = row < 0 ? null : { table, row, ...(cells.length === 1 && { column: cells[0].column }) };
    const recovery = item.width === 'contents' ? 'equal-columns' : plan.columnWidths !== 'contents' ? 'fit-columns' : undefined;
    strongest = { problem: { ...issue, tableWidth: true, recovery }, anchor };
    points = Number(excess[1]);
  }
  return strongest;
}

function joinedInk(boxes) {
  const first = boxes[0];
  if (!first || boxes.some((box, index) => {
    if (!box) return true;
    const height = Math.min(first.bottom - first.top, box.bottom - box.top);
    const overlap = Math.min(first.bottom, box.bottom) - Math.max(first.top, box.top);
    return height <= 0 || overlap < height / 2 || index && Math.abs(box.left - boxes[index - 1].right) > height / 2;
  })) return null;
  return { left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)),
    top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) };
}

function printedCellMarks(text, { items, styles }, viewport, regions) {
  const key = printedTextKey(text);
  const runs = key && printedTextRuns(items, key, { wholeItems: true });
  return (runs || []).flatMap((parts) => {
    const mark = joinedInk(parts.map((item) => item.transform && printedTextBox(item, viewport, styles?.[item.fontName])));
    if (!mark || mark.left < -1 || mark.right > viewport.width + 1 || mark.top < -1 || mark.bottom > viewport.height + 1) return [];
    const aligned = regions.some(({ top, bottom }) => mark.top < bottom + 1 && mark.bottom > top - 1);
    return aligned ? [mark] : [];
  });
}

function uniqueWordCell(plan, cell) {
  const key = printedTextKey(cell.text);
  if ([...key].length < 2) return false;
  const duplicate = plan.tables.some(({ reviewRows }) => reviewRows?.some(({ cells }) =>
    cells.some((other) => other !== cell && printedTextKey(other.text) === key)));
  if (duplicate) return false;
  return !Object.values(plan.current.files).some((file) => typeof file === 'string' && file.includes(cell.text));
}

export async function locateWordTableReview(plan, result, anchor, reader, signal) {
  const table = plan.tables[anchor.table];
  const row = table?.reviewRows?.[anchor.row];
  if (!row) return null;
  const cell = row.cells.find(({ column }) => column === anchor.column);
  const label = row.cells.find(({ column }) => column === 0);
  const review = { anchor, text: (cell ?? label)?.text, rowLabel: label?.text, line: table.line + row.lines[0].first - 1 };
  const lines = row.lines.flatMap(({ first, last }) => Array.from({ length: last - first + 1 }, (_, index) => table.line + first + index - 1));
  const regions = pdfLineRegions(result.map, plan.path, lines);
  // Several pages can inherit one source row, especially around a longtable page break.
  // Verify its printed text before assigning the preview position.
  const candidates = [...new Set([cell, label].filter((item) => item && uniqueWordCell(plan, item)))];
  if (!candidates.length || !regions.length || regions.length > 12) return review;
  const { total } = await reader.info;
  const pages = new Map();
  for (const { page, marks } of regions) {
    if (page > total) continue;
    signal.throwIfAborted();
    const source = await reader.page(page);
    const text = await readPrintedPage(source);
    pages.set(page, { text, viewport: source.getViewport({ scale: 1 }), marks });
  }
  signal.throwIfAborted();
  for (const candidate of candidates) {
    const matches = [];
    for (const [page, { text, viewport, marks }] of pages) {
      for (const mark of printedCellMarks(candidate.text, text, viewport, marks)) matches.push({ page, marks: [mark] });
    }
    if (matches.length === 1) return { ...review, matchedColumn: candidate.column, matchedText: candidate.text,
      target: { pages: matches, revealViewport: true } };
  }
  return review;
}
