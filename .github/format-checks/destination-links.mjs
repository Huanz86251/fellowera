import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { preparePageExtraction } from '../../src/pdf/tagged-pages.js';

const source = await PDFDocument.create();
const { context, catalog } = source;
const [index, obsolete, dispatch, parts] = ['Contents', 'Old policy', 'Dispatch checklist', 'Parts list'].map(title => {
  const page = source.addPage([360, 450]);
  page.drawText(title, { x: 45, y: 395, size: 17 });
  return page;
});

// An alias shares the dispatch target. The encoded space in "part A" belongs to the name.
const target = context.register(context.obj({ D: [dispatch.ref, 'Fit'] }));
catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [
  PDFString.of('alias'), target,
  PDFString.of('dispatch'), target,
  PDFString.of('old'), [obsolete.ref, 'Fit'],
  PDFHexString.of('70 61\t72 74\r\n20 41'), [parts.ref, 'Fit'],
] } }));
const rows = [
  ['Dispatch', { Dest: PDFHexString.of('64 69 73 70 61 74 63 68') }],
  ['Parts', { A: { S: 'GoTo', D: PDFString.of('part A') } }],
  ['Alias', { Dest: PDFString.of('alias') }],
  ['Obsolete', { Dest: PDFString.of('old') }],
];
const root = context.nextRef();
const items = rows.map(() => context.nextRef());
for (const [i, [title, destination]] of rows.entries()) {
  const y = 330 - i * 48;
  index.drawText(title, { x: 45, y, size: 15 });
  index.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [44, y - 4, 164, y + 16], Border: [0, 0, 0], ...destination,
  })));
  context.assign(items[i], context.obj({
    Title: PDFString.of(title), Parent: root, Prev: items[i - 1], Next: items[i + 1], ...destination,
  }));
}
context.assign(root, context.obj({ Type: 'Outlines', First: items[0], Last: items.at(-1), Count: items.length }));
catalog.set(PDFName.of('Outlines'), root);
const bytes = await source.save();
await writeFile(join(argv[2], 'source.pdf'), bytes);

const indices = [4, 3, 1];
const copy = await PDFDocument.create();
for (const page of await copy.copyPages(source, indices.map(n => n - 1))) copy.addPage(page);
const extracted = await preparePageExtraction(await copy.save(), {
  source: new Blob([bytes]), indices, keepTags: false, keepBookmarks: true,
});
await writeFile(join(argv[2], 'selected.pdf'), extracted.bytes);
