import { keyOf, worksheetPreviewTextLimit } from '../spreadsheet/cells.js';
import { readWorksheetTableWindow, withSheetPreview } from '../spreadsheet/sheet-preview-client.js';

export async function readWorksheetExportCells(pages, assets, signal) {
  const bySource = new Map();
  for (const { objects } of pages) {
    for (const item of objects) {
      if (item.kind !== 'table' || !assets.has(item.asset) ||
          !item.preview.clipped?.length && !item.preview.cells.some((row) => row.some((cell) => cell.length >= worksheetPreviewTextLimit))) continue;
      if (!bySource.has(item.asset)) bySource.set(item.asset, new Set());
      bySource.get(item.asset).add(item);
    }
  }
  if (!bySource.size) return pages;

  const complete = new Map();
  for (const [source, tables] of bySource) {
    await withSheetPreview(assets.get(source), signal, async (workbook) => {
      for (const item of tables) {
        signal.throwIfAborted();
        const { cells, row, column, sourceRows, sourceColumns, sourceEncoding } = item.preview;
        const expanded = await readWorksheetTableWindow(workbook, { index: item.sheet, row, column, sourceEncoding,
          rows: sourceRows ? sourceRows.at(-1) + 1 : cells.length,
          columns: sourceColumns ? sourceColumns.at(-1) + 1 : Math.max(...cells.map((values) => values.length)), fullText: true });
        signal.throwIfAborted();
        const clipped = new Map(item.preview.clipped?.map(([key, length, total]) => [key, { length, total }]));
        const exportCells = cells.map((values, r) => values.map((text, c) => {
          const y = sourceRows?.[r] ?? r, x = sourceColumns?.[c] ?? c;
          if (expanded.hiddenRows?.includes(y) || expanded.hiddenColumns?.includes(x)) return text;
          const original = expanded.cells[y]?.[x];
          // Preserve captured values when the source was replaced or the selected window was shortened.
          const saved = clipped.get(keyOf(r, c));
          const expand = saved ? saved.length === text.length && saved.total === original?.length : text.length >= worksheetPreviewTextLimit;
          return expand && original?.startsWith(text) ? original : text;
        }));
        complete.set(item, { ...item, exportCells });
      }
    });
  }
  return pages.map((page) => ({ ...page, objects: page.objects.map((item) => complete.get(item) ?? item) }));
}
