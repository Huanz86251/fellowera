import { worksheetPreviewTextLimit } from '../spreadsheet/cells.js';
import { withSheetPreview } from '../spreadsheet/sheet-preview-client.js';

export async function readWorksheetExportCells(pages, assets, signal) {
  const bySource = new Map();
  for (const { objects } of pages) {
    for (const item of objects) {
      if (item.kind !== 'table' || !assets.has(item.asset) ||
          !item.preview.cells.some((row) => row.some((cell) => cell.length >= worksheetPreviewTextLimit))) continue;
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
        const { cells, row, column } = item.preview;
        const expanded = await workbook.call('window', { index: item.sheet, row, column,
          rows: cells.length, columns: Math.max(...cells.map((values) => values.length)), fullText: true });
        signal.throwIfAborted();
        const exportCells = cells.map((values, r) => values.map((text, c) => {
          const original = expanded.cells[r]?.[c];
          // Preserve captured values when the source was replaced or the selected window was shortened.
          return text.length >= worksheetPreviewTextLimit && original?.startsWith(text) ? original : text;
        }));
        complete.set(item, { ...item, exportCells });
      }
    });
  }
  return pages.map((page) => ({ ...page, objects: page.objects.map((item) => complete.get(item) ?? item) }));
}
