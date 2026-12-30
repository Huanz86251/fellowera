import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { preparePageInsertion, preparePageReorder } from '../src/pdf/edit/page-reorder-inheritance.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { inheritedPageTreePdf } from './pdf-page-reorder-fixture.mjs';
import { editablePdf } from './pdf-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

function pageFacts(page) {
  const font = page.node.Resources().lookup(name('Font'), PDFDict).lookup(name('F1'), PDFDict).get(name('BaseFont'));
  return { media: page.getMediaBox(), crop: page.getCropBox(), rotation: page.getRotation().angle, font: String(font) };
}

test('preserves inherited paper, crop, rotation and fonts through a native cross-parent move', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  try {
    for (const useObjectStreams of [false, true]) {
      const source = await inheritedPageTreePdf({ useObjectStreams, rotatedParent: true });
      const parsed = await PDFDocument.load(source, { updateMetadata: false });
      const prior = parsed.getPages();
      const prepared = await preparePageReorder(source, [prior[2].ref.objectNumber]);
      assert.deepEqual(prepared.subarray(0, source.length), source);
      const staged = await PDFDocument.load(prepared, { updateMetadata: false });
      assert.deepEqual(staged.getPages().map(pageFacts), prior.map(pageFacts));
      assert.ok(staged.getPage(2).node.get(name('Rotate')));
      assert.equal(staged.getPage(3).node.get(name('Resources')), undefined);
      const doc = await engine.open({ kind: 'bytes', bytes: prepared });
      try {
        const before = (await doc.pages.list()).pages;
        await doc.pages.reorder([before[2].ref], { before: before[0].ref });
        const output = await doc.download({ mode: 'rewrite' });
        qpdf.FS.writeFile('/reordered.pdf', output);
        assert.equal(qpdf.callMain(['/reordered.pdf', '--suppress-recovery', '--check']), 0);
        const check = await PDFDocument.load(output, { updateMetadata: false });
        const order = [2, 0, 1, 3];
        assert.deepEqual(check.getPages().map((page) => String(page.ref)), order.map((index) => String(prior[index].ref)));
        assert.deepEqual(check.getPages().map(pageFacts), order.map((index) => pageFacts(prior[index])));
        const fields = (copy) => copy.getForm().getTextField('Account ID');
        assert.equal(fields(check).getText(), '00072');
        assert.deepEqual(fields(check).acroField.getWidgets().map((widget) => String(widget.P())),
          fields(parsed).acroField.getWidgets().map((widget) => String(widget.P())));
        assert.equal(String(check.catalog.get(name('OpenAction'))), String(parsed.catalog.get(name('OpenAction'))));
        assert.equal(String(check.getPage(1).node.get(name('Annots'))), String(prior[0].node.get(name('Annots'))));
      } finally { await doc.close(); }
    }
  } finally { await engine.destroy(); }
});

test('uses the unchanged native path for a flat tree and refuses protected or stale inputs', async () => {
  const flat = await editablePdf();
  assert.equal(await preparePageReorder(flat, [4]), null);
  const nested = await inheritedPageTreePdf();
  await assert.rejects(preparePageReorder(nested, [9999]), /pages selected/u);
  for (const path of ['fixtures/pdf-certificate-signatures/approved.pdf', 'pdf-password-fixture.pdf']) {
    const input = new Uint8Array(await readFile(new URL(path, import.meta.url)));
    await assert.rejects(preparePageReorder(input, [4]), { name: 'NotAllowedError' });
    assert.equal(await preparePageInsertion(input), input);
  }
});

test('identifies unsupported trailer layout and prepares from the native working copy', async () => {
  const source = Buffer.from(await inheritedPageTreePdf({ useObjectStreams: false }));
  const footer = source.lastIndexOf('startxref');
  assert.ok(footer > 0);
  // The indirect offsets stay the same. The byte is added after the whole cross-reference table.
  const bytes = Buffer.concat([source.subarray(0, footer), Buffer.from(' '), source.subarray(footer)]);
  const qpdf = await openQpdf(wasm);
  qpdf.FS.writeFile('/original.pdf', bytes);
  assert.equal(qpdf.callMain(['/original.pdf', '--suppress-recovery', '--check']), 0);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const current = await engine.open({ kind: 'bytes', bytes });
    const refs = (await current.pages.list()).pages.map(({ ref }) => ref.objectNumber);
    await assert.rejects(preparePageReorder(bytes, [refs[2]]), { name: 'DataError' });
    const donor = await PDFDocument.load(await preparePageInsertion(bytes));
    assert.deepEqual(donor.getPages().map(pageFacts), (await PDFDocument.load(bytes)).getPages().map(pageFacts));
    const working = await current.download({ mode: 'rewrite' });
    const prepared = await preparePageReorder(working, [refs[2]]);
    const parsed = await PDFDocument.load(prepared, { updateMetadata: false });
    assert.deepEqual(parsed.getPages().map(({ ref }) => ref.objectNumber), refs);
    assert.equal(pageFacts(parsed.getPage(2)).font, '/Courier');
  } finally { await engine.destroy(); }
});
