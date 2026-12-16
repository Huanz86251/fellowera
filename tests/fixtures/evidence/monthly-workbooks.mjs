import { makeExcel } from '../../../src/spreadsheet/ooxml.js';

export async function makeEvidenceWorkbook(name, sheetName, values) {
  const rows = [['Month', 'Amount', 'Adjustment', 'Unit'], ...values].map((row) =>
    row.map((value) => ({ type: typeof value === 'number' ? 'n' : 's', raw: String(value) })));
  const { blob } = await makeExcel({ sheetName, width: 4, rows });
  return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await blob.arrayBuffer()) };
}

export const january = ['2026-01', 1200, 200, 'items'];
export const march = ['2026-03', 800, 100, 'items'];
export const april = ['2026-04', 1100, 100, 'items'];
export const januaryB = ['2026-01', 420, 438, 'items'];
export const marchB = ['2026-03', 230, 370, 'items'];
export const aprilB = ['2026-04', 400, 460, 'items'];
