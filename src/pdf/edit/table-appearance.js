import { beginMarkedContent, endMarkedContent, PDFDocument, PDFName, PDFOperator, PDFOperatorNames, rgb } from 'pdf-lib';
import { normalizePdfText, pdfFontForText, selectWorksheetTextFonts, wrapPdfText } from '../pdf-text-layout.js';

const padding = 6;
const green = rgb(.16, .29, .23);
const line = rgb(.68, .75, .7);
const white = rgb(1, 1, 1);

function ink(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map((pair) => parseInt(pair, 16) / 255);
  return rgb(...channels);
}

export function tableRowHeights(lines, leading) {
  return lines.map((row) => Math.max(25, Math.max(...row.map((parts) => parts.length)) * leading + padding * 2));
}

export async function layoutTable(pdf, { rows, color, fontSize, worksheet }, signal, base, embedded) {
  const values = rows.map((row) => row.map(normalizePdfText));
  const text = values.flat();
  const select = worksheet ? await selectWorksheetTextFonts(pdf, text, signal, base) : null;
  const font = select ? null : await pdfFontForText(pdf, text, signal, base, 'table', undefined, embedded);
  const cellFonts = select && values.map((row) => row.map(select));
  const measure = (row, col) => (value) => (cellFonts?.[row][col] ?? font).widthOfTextAtSize(value, fontSize);
  const columns = rows[0].map((_, col) => Math.min(156, Math.max(66, ...values.map((row, index) =>
    Math.max(...row[col].split('\n').map(measure(index, col))) + padding * 2))));
  const lines = values.map((row, index) => row.map((value, col) => wrapPdfText(value, columns[col] - padding * 2, measure(index, col))));
  const leading = fontSize * 1.3;
  const heights = tableRowHeights(lines, leading);
  return { font, cellFonts, fontSize, fill: ink(color), columns, lines, leading, heights, width: columns.reduce((sum, value) => sum + value, 0) };
}

export function drawTable(page, layout, { left, top, scale = 1, indices, header, headerIndex = header ? 0 : -1, headerColumn, roles, numeric }) {
  const { width, heights, columns, lines, font, cellFonts, fontSize, fill, leading } = layout;
  const total = indices.reduce((sum, index) => sum + heights[index], 0);
  if (roles) page.pushOperators(beginMarkedContent('Artifact'));
  page.drawRectangle({ x: left, y: top - total * scale, width: width * scale, height: total * scale,
    color: white, borderColor: green, borderWidth: .7 * scale });
  let edge = top;
  for (const [position, index] of indices.entries()) {
    const height = heights[index] * scale;
    const fullHeader = index === headerIndex;
    if (fullHeader || headerColumn) page.drawRectangle({ x: left, y: edge - height,
      width: (fullHeader ? width : columns[0]) * scale, height, color: fill, borderColor: green, borderWidth: .7 * scale });
    if (position > 0) page.drawLine({ start: { x: left, y: edge }, end: { x: left + width * scale, y: edge }, thickness: .55 * scale, color: line });
    edge -= height;
  }
  edge = left;
  for (const column of columns.slice(0, -1)) {
    edge += column * scale;
    page.drawLine({ start: { x: edge, y: top - total * scale }, end: { x: edge, y: top }, thickness: .55 * scale, color: line });
  }
  if (roles) page.pushOperators(endMarkedContent());
  const cells = [];
  edge = top;
  for (const index of indices) {
    const height = heights[index] * scale;
    let x = left;
    for (const [column, parts] of lines[index].entries()) {
      const slot = index * columns.length + column;
      const right = x + columns[column] * scale;
      const marked = Boolean(roles && parts.some((text) => text.trim()));
      if (roles) cells.push({ box: [x, edge - height, right, edge], mcid: marked ? slot : undefined });
      if (marked) page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence,
        [PDFName.of(roles[slot]), page.doc.context.obj({ MCID: slot })]));
      const cellFont = cellFonts?.[index][column] ?? font;
      for (const [i, text] of parts.entries()) {
        if (!text.trim()) continue;
        const inset = numeric?.[index]?.[column] && index !== headerIndex ?
          columns[column] - padding - cellFont.widthOfTextAtSize(text, fontSize) : padding;
        page.drawText(text, { x: x + Math.max(padding, inset) * scale, y: edge - (padding + fontSize + leading * i) * scale,
          size: fontSize * scale, font: cellFont, color: green });
      }
      if (marked) page.pushOperators(endMarkedContent());
      x = right;
    }
    edge -= height;
  }
  return cells;
}

export async function tableAppearance(spec, signal, base, { roles, embedded = Boolean(roles) } = {}) {
  const pdf = await PDFDocument.create();
  const layout = await layoutTable(pdf, spec, signal, base, embedded);
  const width = layout.width + 2;
  const height = layout.heights.reduce((sum, value) => sum + value, 2);
  if (height > 1800) throw new Error('This table is too tall for a page. Shorten the cells or split the table.');
  const cells = drawTable(pdf.addPage([width, height]), layout, { left: 1, top: height - 1, indices: spec.rows.map((_, index) => index),
    header: spec.header, headerColumn: spec.headerColumn, roles });
  const bytes = await pdf.save();
  signal.throwIfAborted();
  return { blob: new Blob([bytes], { type: 'application/pdf' }), width, height, cells,
    contents: spec.rows.map((row) => row.join('\t')).join('\n') };
}
