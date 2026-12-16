import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { annotationKey, localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName } from 'pdf-lib';
import { protectedAnnotationDeletes } from '../src/pdf/edit/review.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { reviewDeletionPdf } from './pdf-review-deletion-fixture.mjs';

const name = PDFName.of;
const qpdfWasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const open = (engine, bytes) => engine.open({ kind: 'bytes', bytes: bytes.slice() });
const list = async (doc) => (await doc.annotations.list()).annotations;
const keptRefs = (rows) => rows.filter(({ nm }) => nm?.startsWith('review-delete-')).map(({ nm, ref, reply, parent, popup, locked, readOnly }) =>
  [nm, annotationKey(ref), reply && annotationKey(reply.to), parent && annotationKey(parent), popup && annotationKey(popup), locked, readOnly]);

test('identifies protected annotation cascades within the selected branch of a live PDF', async (suite) => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const [kind, blocked] of [
      ['group', ['group', 'root']], ['reply', ['reply', 'root']], ['state', ['reply', 'root', 'state']],
      ['popup', ['popup', 'root']], ['unlocked', []],
    ]) await suite.test(kind, async () => {
      const doc = await open(engine, await reviewDeletionPdf(kind));
      try {
        const rows = await list(doc);
        const candidates = protectedAnnotationDeletes(rows);
        assert.deepEqual(rows.filter(({ ref }) => candidates.has(annotationKey(ref))).map(({ nm }) => nm).sort(),
          blocked.map((value) => 'review-delete-' + value));
      } finally { await doc.close(); }
    });
  } finally { await engine.destroy(); }
});

test('writes and reverses a writable reply while preserving protected state and unrelated PDF objects', async () => {
  const source = await reviewDeletionPdf('state');
  const original = source.slice();
  const qpdf = await openQpdf(qpdfWasm);
  function strict(bytes) { assert.equal(qpdfObjectEdits(qpdf, bytes).passesStrictCheck(), true); }
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const doc = await open(engine, source);
  try {
    const rows = await list(doc);
    const before = keptRefs(rows);
    const target = rows.find(({ nm }) => nm === 'review-delete-sibling');
    assert.equal(protectedAnnotationDeletes(rows).has(annotationKey(target.ref)), false);
    const removed = await doc.page(target.ref.page).annotations.delete(target.ref);
    const after = before.filter(([nm]) => nm !== target.nm);
    const bytes = await doc.download({ mode: 'rewrite' });
    strict(source);
    strict(bytes);
    const reopened = await open(engine, bytes);
    try { assert.deepEqual(keptRefs(await list(reopened)), after); }
    finally { await reopened.close(); }
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    assert.equal(pdf.getPageCount(), 3);
    assert.equal(pdf.getForm().getTextField('Applicant').getText(), 'Initial draft');
    const linkedPage = pdf.getPage(1);
    const link = linkedPage.node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
      .find((dict) => dict.get(name('Subtype')) === name('Link'));
    assert.equal(link.lookup(name('A')).lookup(name('URI')).decodeText(), 'https://example.org/review-handoff');
    const undo = await doc.apply({ undoOf: removed.meta.opId });
    assert.deepEqual(keptRefs(await list(doc)), before);
    strict(await doc.download({ mode: 'rewrite' }));
    await doc.apply({ undoOf: undo.meta.opId });
    assert.deepEqual(keptRefs(await list(doc)), after);
    assert.deepEqual(source, original);
  } finally { await doc.close(); await engine.destroy(); }
});
