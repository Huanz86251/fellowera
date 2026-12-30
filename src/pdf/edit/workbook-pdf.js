import { PDFDocument } from 'pdf-lib';
import { bandIndices, tableBands } from '../../shared/table-pagination.js';
import { drawTable, layoutTable, tableRowHeights } from './table-appearance.js';

function columnSlice(layout, { first, end, extent }) {
  if (first === 0 && end === layout.columns.length) return layout;
  // Each printed group paginates at its own scale. Only its visible cells need vertical space.
  const lines = layout.lines.map((row) => row.slice(first, end));
  return { ...layout, columns: layout.columns.slice(first, end), width: extent,
    lines, heights: tableRowHeights(lines, layout.leading),
    cellFonts: layout.cellFonts && layout.cellFonts.map((row) => row.slice(first, end)) };
}

function* worksheetBands(heights, available, headerIndex) {
  for (const band of tableBands(heights, available, { repeat: headerIndex === 0 ? 1 : 0 })) {
    yield { ...band, indices: bandIndices(band) };
    if (headerIndex > 0 && band.end > headerIndex) {
      const start = band.end;
      if (start < heights.length) for (const next of tableBands([heights[headerIndex], ...heights.slice(start)], available, { repeat: 1 })) {
        const indices = bandIndices(next).map((index) => index === 0 ? headerIndex : start + index - 1);
        yield { ...next, end: start + next.end - 1, indices };
      }
      break;
    }
  }
}

export async function workbookPdf({ rows, header, headerIndex = header ? 0 : -1, orientation = 'auto', numeric }, signal, progress = () => {}) {
  const output = await PDFDocument.create();
  const layout = await layoutTable(output, { rows, color: '#e4f0e8', fontSize: 13, worksheet: true }, signal);
  const landscape = orientation === 'landscape' || orientation === 'auto' && layout.width > 550;
  const [width, height] = landscape ? [842, 595] : [595, 842];
  const margin = 32;
  const printableHeight = height - margin * 2;
  const printableWidth = width - margin * 2;
  const columnBands = [...tableBands(layout.columns, printableWidth / .68)];
  for (const [section, columns] of columnBands.entries()) {
    const sheet = columnSlice(layout, columns);
    const aligned = numeric?.map((row) => row.slice(columns.first, columns.end));
    const widthScale = Math.min(1, printableWidth / sheet.width);
    const available = printableHeight / widthScale;
    for (const band of worksheetBands(sheet.heights, available, headerIndex)) {
      signal.throwIfAborted();
      const scale = Math.min(widthScale, printableHeight / band.extent);
      drawTable(output.addPage([width, height]), sheet, {
        left: margin, top: height - margin, scale, indices: band.indices, headerIndex, numeric: aligned,
      });
      progress(section * rows.length + band.end, columnBands.length * rows.length);
    }
  }
  const bytes = await output.save();
  signal.throwIfAborted();
  return { blob: new Blob([bytes], { type: 'application/pdf' }), total: output.getPageCount() };
}
