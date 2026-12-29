import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import process from 'node:process';
import { exportFigure } from '../../src/diagram/export.js';
import { worksheetItem } from '../../src/diagram/media.js';
import { diagramDefaults, diagramFile, parseDiagram, tableWindow } from '../../src/diagram/model.js';
import { readWorksheetTableWindow, visibleWorksheetTable, withSheetPreview } from '../../src/spreadsheet/sheet-preview-client.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

// Replace only the browser transport. Export opens the source again to expand clipped cells.
Object.defineProperty(globalThis, 'Worker', { value: class {
  async postMessage({ action, payload, id }) {
    if (action === 'open') this.book = await openSheetPreview(payload.file);
    const value = action === 'open' ? this.book.sheets : await this.book.previewWindow(payload.index, payload);
    this.onmessage({ data: { id, value } });
  }
  terminate() {}
} });

const path = process.argv[2];
const asset = { id: 'a'.repeat(32), kind: 'workbook', name: basename(path), blob: new Blob([await readFile(path)]) };
const signal = AbortSignal.timeout(20_000);
const table = await withSheetPreview(asset, signal, async (client, sheets) => {
  const visible = sheets.map((sheet, index) => ({ ...sheet, index })).filter(sheet => !sheet.hidden);
  assert.deepEqual(visible.map(sheet => sheet.name), ['View']);
  const request = { index: visible[0].index, row: 17, column: 1, ...tableWindow };
  const preview = visibleWorksheetTable(await readWorksheetTableWindow(client, request));
  assert.equal(preview.cells[1][1], 'Label' + 'a'.repeat(506));
  return worksheetItem(1, asset, visible[0], preview, [80, 40], diagramDefaults);
});
const { objects } = parseDiagram(await diagramFile({ objects: [table] }).text());
for (const format of ['drawio', 'pptx']) {
  const output = await exportFigure(objects, { format, title: 'Handoff', slideSize: 'drawing' }, signal, new Map([[asset.id, asset]]));
  await writeFile(path + '.' + format, new Uint8Array(await output.arrayBuffer()));
}
