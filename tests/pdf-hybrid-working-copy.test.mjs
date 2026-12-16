import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { mayHaveHybridIndex, prepareHybridWorkingCopy } from '../src/pdf/hybrid-working-copy.js';
import { writeRotationRevision } from '../src/pdf/edit/rotation-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { hybridLink, hybridPdf } from './pdf-hybrid-fixture.mjs';
import { editablePdf, withPdfHeaderPrefix } from './pdf-fixture.mjs';

const engineOptions = { defaultFallbackFonts: false, runtime: { prefer: 'wasm' } };
const name = PDFName.of;

test('uses a disposable xref view for hybrid sources and their newer classic revisions', async () => {
  const signal = new AbortController().signal;
  const engine = localEngine(engineOptions);
  const qpdf = await openQpdf(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url).pathname);
  try {
    const ordinary = await editablePdf();
    assert.equal(mayHaveHybridIndex(ordinary), false);
    for (const free of [false, true]) {
      const fixture = await hybridPdf({ free });
      const prefixed = withPdfHeaderPrefix(fixture);
      const rotation = [{ number: 4, rotation: 90 }, { number: 12, rotation: 0 }];
      const inputs = [fixture, prefixed, await writeRotationRevision(qpdf, fixture, rotation), await writeRotationRevision(qpdf, prefixed, rotation)];
      for (const source of inputs) {
        const doc = await engine.open({ kind: 'bytes', bytes: source });
        try {
          const snapshot = await doc.signatures.list();
          const baseline = await doc.annotations.list();
          assert.equal(baseline.annotations.some(({ subtype }) => subtype === 'link'), false);
          assert.equal(mayHaveHybridIndex(source), true);
          assert.equal(await prepareHybridWorkingCopy(source, { ...snapshot, chainValid: false }, signal), null);
          assert.equal(await prepareHybridWorkingCopy(source, { ...snapshot, signatures: [{}] }, signal), null);
          const view = await prepareHybridWorkingCopy(source, snapshot, signal);
          assert.deepEqual(await prepareHybridWorkingCopy(source), view);
          assert.deepEqual(Buffer.from(view.subarray(0, source.length)), Buffer.from(source));
          assert.ok(view.length > source.length);
          const resolved = await engine.open({ kind: 'bytes', bytes: view });
          try {
            const { pages } = await resolved.pages.list();
            assert.deepEqual(pages.map(({ ref }) => ref.objectNumber), [4, 12]);
            const { annotations } = await resolved.annotations.list();
            const link = annotations.find(({ subtype }) => subtype === 'link');
            assert.equal(link.ref.objectNumber, 16);
            assert.equal(link.target.uri, hybridLink);
            await resolved.pages.rotate([pages[0].ref], 90);
            const output = await resolved.download({ mode: 'rewrite' });
            assert.notDeepEqual(Buffer.from(output.subarray(0, source.length)), Buffer.from(source));
            const pdf = await PDFDocument.load(output, { updateMetadata: false });
            assert.equal(pdf.getPage(0).getRotation().angle, 90);
            const raw = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref, PDFDict));
            assert.equal(raw.find((item) => item.get(name('Subtype')) === name('Link')).lookup(name('A'), PDFDict)
              .get(name('URI')).decodeText(), hybridLink);
            assert.equal(pdf.getForm().getTextField('Project name').getText(), 'Old value');
          } finally {
            await resolved.close();
          }
        } finally {
          await doc.close();
        }
      }
    }
  } finally {
    await engine.destroy();
  }
});

test('reads one direct Flate filter in an array with exactly paired parameters', async () => {
  const qpdf = await openQpdf(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url).pathname);
  const strict = (bytes) => qpdfObjectEdits(qpdf, bytes).passesStrictCheck();
  for (const free of [true, false]) {
    for (const filter of ['array', 'array-null', 'array-up', 'name-up']) {
      const source = await hybridPdf({ free, filter });
      assert.ok(strict(source), filter);
      const view = await prepareHybridWorkingCopy(source);
      assert.ok(view && strict(view), filter);
      assert.deepEqual(Buffer.from(view.subarray(0, source.length)), source);
      const pdf = await PDFDocument.load(view, { updateMetadata: false });
      const link = pdf.context.lookup(pdf.getPage(0).node.Annots().asArray().at(-1), PDFDict);
      assert.equal(link.lookup(name('A'), PDFDict).get(name('URI')).decodeText(), hybridLink);
    }
  }
  for (const filter of ['hex-and-flate', 'array-extra-params', 'unknown']) {
    const source = await hybridPdf({ free: false, filter });
    if (filter === 'hex-and-flate') assert.ok(strict(source));
    assert.equal(await prepareHybridWorkingCopy(source), null, filter);
  }
});
