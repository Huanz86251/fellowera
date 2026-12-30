import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFName, PDFHexString } from 'pdf-lib';
import { layeredExtractionPdf } from '../../tests/pdf-page-extract-layer-fixture.mjs';
import { preparePdfAssembly } from '../../src/pdf/tagged-pages.js';

const bindings = page => page.node.Resources().lookup(PDFName.of('Properties'));
const sources = [];
const output = await PDFDocument.create();
// Both inputs reuse the same two resource keys but have independent layers.
// Reverse the first pair of pages. The second page of each source has a rotated crop.
for (const [index, label] of ['A', 'Café 東京'].entries()) {
  const pdf = await PDFDocument.load(await layeredExtractionPdf());
  for (const key of ['Operating', 'Alternate']) {
    const layer = bindings(pdf.getPage(1)).lookup(PDFName.of(key));
    layer.set(PDFName.of('Name'), PDFHexString.fromText(label + ' ' + key));
  }
  const order = index ? [2, 3] : [3, 2];
  const mapping = order.map((from, slot) => ({ from, to: index * 2 + slot }));
  const pages = await output.copyPages(pdf, order.map(number => number - 1));
  for (const page of pages) output.addPage(page);
  sources.push({ file: new File([await pdf.save()], label + '.pdf'), mapping });
}
const { bytes } = await preparePdfAssembly(await output.save(), sources, { bookmarkMode: 'none', keepOpening: false });
await writeFile(join(argv[2], 'merged.pdf'), bytes);

// Swapping two hidden bindings leaves the layer names and default view intact.
const swapped = await PDFDocument.load(bytes);
const first = bindings(swapped.getPage(0));
const last = bindings(swapped.getPage(3));
const key = PDFName.of('Alternate');
const original = first.get(key);
first.set(key, last.get(key));
last.set(key, original);
await writeFile(join(argv[2], 'swapped.pdf'), await swapped.save());
