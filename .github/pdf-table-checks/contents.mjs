import { Buffer } from 'node:buffer';
import { PDFDocument, PDFName } from 'pdf-lib';
import { preparePdfContents } from '../../src/pdf/pdf-contents-file.js';
import { defaultContentsOptions } from '../../src/pdf/pdf-contents-layout.js';
import { pdfContentsFixture } from '../../tests/pdf-contents-fixture.mjs';

async function insert(source) {
  return preparePdfContents({
    file: new Blob([source]), excluded: [], signal: new AbortController().signal,
    draft: { ...defaultContentsOptions, paper: 'letter', offset: 1,
      title: 'Maintenance contents', folio: 'Contents', untitled: 'Untitled bookmark' },
  });
}

const source = await pdfContentsFixture({ count: 42, inherited: true });
const { bytes } = await insert(source);
const control = await insert(await pdfContentsFixture({ count: 42 }));
const samples = { source, result: bytes, control: control.bytes };
for (const key of ['Rotate', 'CropBox']) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  pdf.getPage(1).node.delete(PDFName.of(key));
  samples[key] = await pdf.save({ updateFieldAppearances: false });
}
console.log(JSON.stringify(samples, (_, data) => data instanceof Uint8Array ? Buffer.from(data).toString('base64') : data));
