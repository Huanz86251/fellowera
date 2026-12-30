import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { PDFDocument } from 'pdf-lib';
import { writePdfBatchZip } from '../../src/pdf/compression-archive.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { stringCell } from '../../src/spreadsheet/cells.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const folder = process.argv[2];
const { blob } = await makeExcel({
  sheets: [{
    sheetName: 'Readings', width: 2, wrapMultiline: true,
    layout: { header: true, columnWidths: [26, 18] },
    rows: [['Station', 'Lux'], [' North & West ', '057'], ['A\nB', '120']].map((row) => row.map(stringCell)),
  }],
});
await writeFile(join(folder, 'readings.xlsx'), new Uint8Array(await blob.arrayBuffer()));

// A producer can end workbook.xml with an extension list and omit calcPr.
// Exercise a save which must insert the recalculation settings before it.
const reader = new ZipReader(new BlobReader(blob));
const writer = new ZipWriter(new BlobWriter(blob.type));
for (const entry of await reader.getEntries()) {
  let source = await entry.getData(new TextWriter());
  if (entry.filename === 'xl/workbook.xml') {
    assert.doesNotMatch(source, /<calcPr\b/u);
    source = source.replace('</workbook>', '<extLst/></workbook>');
  }
  if (entry.filename === 'xl/worksheets/sheet1.xml') {
    // Locally prefixed rows can reset the default namespace. B2 must be added
    // before the extension list, with the row's namespace on both cell and value.
    const row = '<s:row xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns="" r="2">' +
      '<s:c r="A2" t="inlineStr"><s:is><s:t xml:space="preserve"> North &amp; West </s:t></s:is></s:c><s:extLst/></s:row>';
    source = source.replace(/<row r="2"[^>]*>.*?<\/row>/su, row);
    assert.ok(source.includes(row));
  }
  await writer.add(entry.filename, new TextReader(source));
}
await reader.close();
const { book } = await Workbook.open(new File([await writer.close()], 'stations.xlsx'));
book.edit({ row: 1, col: 1, type: 'n', text: '63' });
book.edit({ row: 2, col: 0, type: 's', text: ' East ' });
await writeFile(join(folder, 'edited.xlsx'), new Uint8Array(await (await book.save()).arrayBuffer()));

const document = await PDFDocument.create();
document.addPage([72, 72]);
const pdf = new Blob([await document.save()], { type: 'application/pdf' });
const batch = await writePdfBatchZip([{ name: 'Résumé.pdf', blob: pdf }, { name: 'Notes.pdf', blob: pdf }],
  AbortSignal.timeout(5000));
await writeFile(join(folder, 'batch.zip'), new Uint8Array(await batch.arrayBuffer()));
