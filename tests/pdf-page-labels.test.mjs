import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { loadConfigFromFile } from 'vite';
import { inspectPageLabelFile, preparePageLabelFile, repairFixedPageCopyLabels, writePageLabelSections } from '../src/pdf/page-label-file.js';
import { indexPageLabels, resolvePdfPageTarget } from '../src/pdf/page-label-navigation.js';
import { editPageLabelRange, formatPageLabel, pageLabelAt, standardPageLabels } from '../src/pdf/pdf-page-labels.js';
import { multilingualLabelPdf, navigationPacketPdf } from './pdf-page-label-fixture.mjs';

const name = PDFName.of;
const signal = new AbortController().signal;
const pdfFile = (bytes) => new File([bytes], 'Packet.pdf', { type: 'application/pdf' });
const label = (rules, page) => formatPageLabel(pageLabelAt(rules, page), page);

async function nativeLabels(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  try { return await (await task.promise).getPageLabels(); }
  finally { await task.destroy(); }
}

test('projects moved literal page labels in the application and worker without renumbering the numeric body', async () => {
  const configPath = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configPath);
  const directory = new URL('.', import.meta.resolve('@embedpdf/engine-core'));
  const chunks = (await readdir(directory)).filter((entry) => /^Change-[^/]+\.js$/u.test(entry));
  assert.equal(chunks.length, 1);
  const url = new URL(chunks[0], directory);
  const source = await readFile(url, 'utf8');
  const transform = (plugins) => plugins.find(({ name }) => name?.startsWith('embedpdf-')).transform(source, fileURLToPath(url)) ?? source;
  const browser = transform(config.plugins);
  assert.equal(transform(config.worker.plugins()), browser);
  const load = (code) => import('data:text/javascript,' + encodeURIComponent(code.replace(/"(\.\/[^"\n]+)"/gu,
    (_, relative) => JSON.stringify(new URL(relative, url).href)) + '\nexport { pagesAfter, sectionsAfterMove };'));
  const { pagesAfter, sectionsAfterMove: projected } = await load(browser);
  const fixed = (firstPage, prefix) => ({ firstPage, prefix, style: null, firstNumber: 1 });
  const numbered = { firstPage: 1, prefix: '', style: 'lowerRoman', firstNumber: 3 };
  const sections = [fixed(0, 'Front-A'), numbered, fixed(3, ''), fixed(4, 'Révision quai'), fixed(6, 'Annex-Z')];
  const moved = projected(sections, 7, [3, 4, 6], 2);
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => label(moved, index + 1)),
    ['Front-A', 'iii', '', 'Révision quai', 'Annex-Z', 'iv', 'Révision quai']);
  const bodyMove = projected(sections, 7, [2], 1);
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => label(bodyMove, index + 1)),
    ['Front-A', 'iii', 'iv', '', 'Révision quai', 'Révision quai', 'Annex-Z']);

  const pages = Array.from({ length: 7 }, (_, index) => ({ index, label: label(sections, index + 1) || null,
    ref: { kind: 'objectNumber', objectNumber: index + 1 } }));
  const prediction = pagesAfter({ pages, labels: sections }, { type: 'pages.reorder',
    pages: [pages[6].ref, pages[4].ref, pages[3].ref], position: { after: pages[1].ref } });
  assert.deepEqual(prediction.pages.map(({ ref, label }) => [ref.objectNumber, label]),
    [[1, 'Front-A'], [2, 'iii'], [7, 'Annex-Z'], [5, 'Révision quai'], [4, null], [3, 'iv'], [6, 'Révision quai']]);

  const { sectionsAfterMove: original } = await load(source);
  const numericOnly = [standardPageLabels[0], numbered];
  assert.deepEqual(projected(numericOnly, 6, [3, 4], 0), original(numericOnly, 6, [3, 4], 0));
  assert.deepEqual(projected([], 6, [4], 0), []);
  assert.ok(config.optimizeDeps.exclude.includes('@embedpdf/engine-core'));
});

test('keeps fixed labels on copied pages while preserving surrounding native numbering', async () => {
  const [source, output] = await Promise.all([PDFDocument.create(), PDFDocument.create()]);
  for (let index = 0; index < 5; index++) source.addPage();
  for (let index = 0; index < 8; index++) output.addPage();
  const fixed = (firstPage, prefix) => ({ firstPage, style: null, prefix, firstNumber: 1 });
  const roman = (firstPage) => ({ firstPage, style: 'lowerRoman', prefix: 'R-', firstNumber: 4 });
  const original = [fixed(0, 'مقدمة'), roman(1), fixed(3, ''), fixed(4, 'Załącznik')];
  writePageLabelSections(source, original);
  writePageLabelSections(output, [fixed(0, 'مقدمة'), roman(4), fixed(6, ''), fixed(7, 'Załącznik')]);
  const staged = await nativeLabels(await output.save());
  repairFixedPageCopyLabels(source, output, [{ from: 1, to: 1 }, { from: 4, to: 2 }, { from: 5, to: 3 }]);
  assert.deepEqual(await nativeLabels(await output.save()), [
    'مقدمة', 'مقدمة', '', 'Załącznik', 'R-iv', 'R-v', '', 'Załącznik',
  ]);
  assert.deepEqual(staged.slice(4), ['R-iv', 'R-v', '', 'Załącznik']);

  repairFixedPageCopyLabels(source, output, [{ from: 2, to: 4 }]);
  assert.deepEqual(await nativeLabels(await output.save()), [
    'مقدمة', 'مقدمة', '', 'Załącznik', 'R-iv', 'R-v', '', 'Załącznik',
  ]);
});

test('keeps explicit positions, exact labels and ambiguous navigation separate', () => {
  const index = indexPageLabels(['i', 'ii', '1', 'Divider', 'Divider', 'A-4', '٤', ' Résumé ', 'a-4']);
  assert.deepEqual(resolvePdfPageTarget('1', index, 9), [3]);
  assert.deepEqual(resolvePdfPageTarget('#1', index, 9), [1]);
  assert.deepEqual(resolvePdfPageTarget('＃２', index, 9), [2]);
  assert.deepEqual(resolvePdfPageTarget('divider', index, 9), [4, 5]);
  assert.deepEqual(resolvePdfPageTarget('A-4', index, 9), [6]);
  assert.deepEqual(resolvePdfPageTarget('a-4', index, 9), [9]);
  assert.deepEqual(resolvePdfPageTarget('٤', index, 9), [7]);
  assert.deepEqual(resolvePdfPageTarget('#٤', index, 9), [4]);
  assert.deepEqual(resolvePdfPageTarget('٣', null, 9), [3]);
  assert.deepEqual(resolvePdfPageTarget('۳', null, 9), [3]);
  assert.deepEqual(resolvePdfPageTarget('Re\u0301sume\u0301', index, 9), [8]);
  assert.deepEqual(resolvePdfPageTarget('#10', index, 9), []);
  assert.equal(indexPageLabels(['1', '2']), null);
});

test('edits bounded ranges, continues the preceding section and preserves surrounding labels', () => {
  const first = editPageLabelRange(standardPageLabels, 10, { first: 1, last: 3, style: 'lowerRoman', prefix: '', start: 1 }).sections;
  const second = editPageLabelRange(first, 10, { first: 4, last: 8, style: 'decimal', prefix: 'A-', start: 4 }).sections;
  const continued = editPageLabelRange(second, 10, { first: 8, last: 9, style: 'continue' }).sections;
  assert.deepEqual(Array.from({ length: 10 }, (_, index) => label(continued, index + 1)),
    ['i', 'ii', 'iii', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8', 'A-9', '10']);
  const restored = editPageLabelRange(continued, 10, { first: 5, last: 6, style: 'physical' }).sections;
  assert.deepEqual([4, 5, 6, 7].map((page) => label(restored, page)), ['A-4', '5', '6', 'A-7']);
  assert.equal(editPageLabelRange(first, 10, { first: 1, last: 2, style: 'continue' }).error, 'preceding');
  assert.equal(editPageLabelRange(first, 10, { first: 2, last: 1, style: 'physical' }).error, 'range');
  assert.equal(editPageLabelRange(first, 10, { first: 2, last: 3, style: 'upperRoman', prefix: '', start: 3999 }).error, 'number');
});

test('round-trips whitespace in hexadecimal labels, UTF-8 BOM, repeated letters and a named appendix', async () => {
  const input = await multilingualLabelPdf();
  const file = pdfFile(input);
  const original = await inspectPageLabelFile(file);
  const expected = ['Y', 'Z', 'AA', 'BB', '٤', '章', ' Long prefix - 19'];
  assert.deepEqual(await nativeLabels(input), expected);
  assert.deepEqual(expected.map((_, index) => label(original.sections, index + 1)), expected);
  const { sections } = editPageLabelRange(original.sections, original.total, { first: 7, last: 7, style: 'decimal', prefix: '附件-', start: 42 });
  const output = await preparePageLabelFile({ file, sections, signal });
  assert.equal(output.status, 'ready');
  assert.deepEqual(await nativeLabels(output.bytes), expected.slice(0, -1).concat('附件-42'));
});

test('writes and reloads a nested number tree, then removes its catalogue entry on reset', async () => {
  const pdf = await PDFDocument.create();
  const sections = Array.from({ length: 70 }, (_, firstPage) => {
    pdf.addPage();
    return { firstPage, style: null, prefix: `Item ${firstPage + 101}`, firstNumber: 1 };
  });
  const file = pdfFile(await pdf.save());
  const result = await preparePageLabelFile({ file, sections, signal });
  const loaded = await PDFDocument.load(result.bytes);
  assert.equal(loaded.catalog.lookup(name('PageLabels')).lookup(name('Kids')).size(), 2);
  assert.deepEqual((await inspectPageLabelFile(pdfFile(result.bytes))).sections, sections);
  assert.deepEqual(await nativeLabels(result.bytes), sections.map(({ prefix }) => prefix));
  const reset = await preparePageLabelFile({ file: pdfFile(result.bytes), sections: standardPageLabels, signal });
  assert.equal((await PDFDocument.load(reset.bytes)).catalog.has(name('PageLabels')), false);
  assert.equal(await nativeLabels(reset.bytes), null);
});

test('keeps page content, named locations, bookmark hierarchy and active form values', async () => {
  const bytes = await navigationPacketPdf(), file = pdfFile(bytes);
  const { sections } = await inspectPageLabelFile(file);
  const edit = editPageLabelRange(sections, 8, { first: 7, last: 8, style: 'decimal', prefix: 'A-', start: 4 });
  const result = await preparePageLabelFile({ file, sections: edit.sections, signal });
  const before = await PDFDocument.load(bytes), after = await PDFDocument.load(result.bytes);
  assert.deepEqual(await nativeLabels(result.bytes), ['i', 'ii', '1', '2', 'Divider', 'Divider', 'A-4', 'A-5']);
  for (const pdf of [before, after]) {
    assert.equal(pdf.getForm().getTextField('Customer number').getText(), 'REF-000034');
    assert.equal(pdf.catalog.lookup(name('Outlines')).lookup(name('Count')).asNumber(), 5);
    assert.equal(pdf.catalog.lookup(name('Dests')).lookup(name('project-checks')).get(0).toString(), pdf.getPage(4).ref.toString());
    assert.equal(pdf.getPage(4).node.Annots().size(), 7);
  }
  for (const [index, page] of before.getPages().entries()) {
    const streams = (pdfPage) => pdfPage.node.Contents().asArray().map((entry) => {
      const stream = pdfPage.node.context.lookup(entry, PDFRawStream);
      return stream.getContents();
    });
    assert.deepEqual(streams(after.getPage(index)), streams(page));
    assert.deepEqual(after.getPage(index).getCropBox(), page.getCropBox());
    assert.equal(after.getPage(index).getRotation().angle, page.getRotation().angle);
  }
});

test('blocks a signature-bearing original and a malformed section before serializing', async () => {
  const input = await navigationPacketPdf(), file = pdfFile(input);
  const signed = await PDFDocument.load(input);
  const signature = signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 8, 50, 10] }));
  signed.catalog.set(name('Perms'), signed.context.obj({ DocMDP: signature }));
  const original = pdfFile(await signed.save());
  assert.deepEqual(await inspectPageLabelFile(file, original), { status: 'signed' });
  assert.deepEqual(await preparePageLabelFile({ file, original, signal, sections: standardPageLabels }), { status: 'signed' });
  await assert.rejects(() => preparePageLabelFile({ file, signal, sections: [{ ...standardPageLabels[0], firstPage: 1 }] }), /numbering limits/u);
});

test('matches case variants of PDF folios without losing exact matches or merging dotless i', () => {
  const labels = ['Straße-1', 'STRASSE-1', 'ΟΣ-2', 'İ-3', 'ı-3', 'I-3', 'Büro-4'];
  const index = indexPageLabels(labels);
  assert.deepEqual(resolvePdfPageTarget('Straße-1', index, 7), [1]);
  assert.deepEqual(resolvePdfPageTarget('strasse-1', index, 7), [1, 2]);
  assert.deepEqual(resolvePdfPageTarget('οσ-2', index, 7), [3]);
  assert.deepEqual(resolvePdfPageTarget('i-3', index, 7), [6]);
  assert.deepEqual(resolvePdfPageTarget('bu\u0308ro-4', index, 7), [7]);
  assert.deepEqual(resolvePdfPageTarget('#2', index, 7), [2]);
});
