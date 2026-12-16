import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { makeExcel } from '../../../src/spreadsheet/ooxml.js';
import { april, aprilB, january, januaryB, makeEvidenceWorkbook, march, marchB } from './monthly-workbooks.mjs';

export const procurementClaim = 'SKU 6315 · 858 items · January decline 14.2%';

export async function procurementWorkbook(count = 70) {
  const rows = count === 70 ? Array.from({ length: count }, () => Array(6).fill(null)) :
    Array.from({ length: count }, (_, row) => [
      { type: 's', raw: 'SKU-' + (10_000 + row) }, { type: 's', raw: 'Shipment-' + (20260101 + row) },
      { type: 's', raw: 'Warehouse-' + (row % 75) }, { type: 's', raw: 'Bin ' + (row % 930) },
      { type: 's', raw: 'items' }, { type: 'n', raw: String((row * 4819) % 9129) },
    ]);
  rows[0][0] = { type: 's', raw: 'SKU' };
  rows[0][5] = { type: 's', raw: 'Count' };
  rows[36][5] = { type: 'n', raw: '857' };
  rows[37][0] = { type: 's', raw: '6315' };
  rows[37][5] = { type: 'n', raw: '858' };
  rows[38][5] = { type: 'n', raw: '859' };
  rows.at(-1)[0] = { type: 's', raw: count === 70 ? 'Unrelated shipment' : 'UNGRANTED-SYNTHETIC-ROW' };
  const { blob } = await makeExcel({ sheetName: '采购明细', rows, width: 6 });
  return { name: 'Receiving.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await blob.arrayBuffer()) };
}

export async function procurementFiles(count) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([520, 480]).drawText(procurementClaim, { font, size: 17, x: 61, y: 361 });
  const [receiving, baseline, comparison, capture] = await Promise.all([
    procurementWorkbook(count),
    makeEvidenceWorkbook('Table A.xlsx', 'Baseline', [april, january, march]),
    makeEvidenceWorkbook('Table B.xlsx', 'Comparison', [marchB, januaryB, aprilB]),
    readFile(new URL('./adafruit-6315.json', import.meta.url)),
  ]);
  return { manuscript: { name: 'Procurement review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) },
    receiving, baseline, comparison, capture };
}

export const procurementCalculation = {
  version: 1, sources: [{ id: 'a', keys: ['A'] }, { id: 'b', keys: ['A'] }],
  inputs: [['gross', 'a', 'B'], ['returns', 'a', 'C'], ['one', 'b', 'B'], ['two', 'b', 'C']]
    .map(([id, source, column]) => ({ id, source, column, unit: 'items' })),
  steps: [
    { id: 'baseline', op: 'subtract', args: ['gross', 'returns'] },
    { id: 'comparison', op: 'add', args: ['one', 'two'] },
    { id: 'difference', op: 'subtract', args: ['baseline', 'comparison'] },
    { id: 'decline', op: 'divide', args: ['difference', 'baseline'] },
  ],
  output: 'decline', display: { kind: 'percent', places: 1 },
};
