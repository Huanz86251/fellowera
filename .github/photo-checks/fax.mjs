import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, stdin } from 'node:process';
import { text } from 'node:stream/consumers';
import { PDFDocument, PDFRawStream, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { openEmbeddedImages } from '../../src/pdf/embedded-images.js';

const pdf = await PDFDocument.create({ updateMetadata: false });
const cases = JSON.parse(await text(stdin));
const filter = 'CCITTFaxDecode';
function addPage(width, height, bytes, wrapped) {
  const params = { K: -1, Columns: width };
  const dict = pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height,
    ColorSpace: 'DeviceGray', BitsPerComponent: 1,
    Filter: wrapped ? [filter] : filter,
    DecodeParms: wrapped ? [{ ...params, BlackIs1: true, Rows: height }] : params,
  });
  const ref = pdf.context.register(PDFRawStream.of(dict, bytes));
  const page = pdf.addPage([width, height]);
  page.pushOperators(concatTransformationMatrix(width, 0, 0, height, 0, 0),
    drawObject(page.node.newXObject('Scan', ref)));
}

for (const [width, height, hex] of cases) {
  const bytes = Buffer.from(hex, 'hex');
  addPage(width, height, bytes, true);
  addPage(width, height, bytes, false);
}
// Damaged end markers must never deliver partial images.
const [w, h, sample] = cases.at(-1);
for (const wrapped of [true, false]) addPage(w, h, Buffer.from(sample, 'hex').subarray(0, -2), wrapped);

const bytes = await pdf.save({ updateFieldAppearances: false });
await writeFile(join(argv[2], 'scans.pdf'), bytes);
const file = new Blob([bytes]);
const source = await openEmbeddedImages({ file, allowCopy: true });
for (let i = 0; i < pdf.getPageCount(); i++) {
  const scan = source.scan(i + 1);
  assert.equal(scan.status, 'ready');
  assert.equal(scan.images.length, 1);
  const result = await source.load(scan.images[0].id);
  if (i >= cases.length * 2) {
    assert.deepEqual(result, { status: 'unsupported', reason: 'encoding' });
    continue;
  }
  assert.equal(result.status, 'ready', 'Scan ' + i);
  await writeFile(join(argv[2], i + '.png'), result.bytes);
}
