import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef } from 'pdf-lib';
import { appendPdfRevision } from '../src/pdf/edit/incremental-revision.js';
import { checkNoteRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { verifiedStickyNoteDelta } from '../src/pdf/edit/sticky-note-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { appendedRevisionPath, retainsSignedPrefix } from '../src/pdf/signature-ranges.js';
import { noteRevisionSource } from './pdf-note-revision-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const contents = 'Notes Café 复核 😀';

// Generate a small PDF with the same dictionary shape as a native sticky-note append.
async function addNote(original, text = contents) {
  const pdf = await PDFDocument.load(original, { updateMetadata: false });
  const { context } = pdf;
  const target = pdf.getPage(1);
  const bounds = [64, 174, 84, 194];
  const paint = context.flateStream('q 0.8 g 64 174 20 20 re f Q', {
    BBox: bounds, FormType: 1, Resources: {}, Subtype: 'Form', Type: 'XObject',
  });
  // Leave space for xref and object-stream containers omitted by the object parser.
  const appearance = PDFRef.of(context.largestObjectNumber + 64);
  context.assign(appearance, paint);
  const data = context.obj({ Type: 'Annot', Subtype: 'Text', Name: 'Comment', Rect: bounds, P: target.ref,
    Contents: PDFHexString.fromText(text), AP: { N: appearance }, F: 4 });
  const annotation = context.register(data);
  const existing = target.node.Annots()?.asArray() ?? [];
  target.node.set(name('Annots'), context.obj([...existing, annotation]));
  const bytes = appendPdfRevision(original, context, [[target.ref, target.node], [annotation, data], [appearance, paint]]);
  return { bytes, note: { page: target.ref.objectNumber, annotation: annotation.objectNumber } };
}

async function analyze(engine, bytes, priorOffset = 1) {
  const doc = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  try {
    const snapshot = await doc.signatures.list();
    assert.ok(snapshot.chainValid);
    const revisions = snapshot.revisions;
    const prior = revisions.at(-1 - priorOffset);
    const latest = revisions.at(-1);
    const diff = await doc.signatures.analyze({ since: { revisionIndex: prior.index }, until: { revisionIndex: latest.index } });
    const head = new TextDecoder().decode(bytes.subarray(latest.xrefOffset, latest.xrefOffset + 24));
    const xref = /^xref\s/u.test(head) ? null : Number(/^(\d+)\s+0\s+obj/u.exec(head)?.[1]);
    return { diff, xref, prior, snapshot };
  } finally { await doc.close(); }
}

test('verifies one exact sticky-note addition and a reopened append in classic and stream histories', async () => {
  const qpdf = await openQpdf(wasm);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const stream of [false, true]) {
      let source = await noteRevisionSource({ stream });
      for (const text of ['The first local note', contents]) {
        const { bytes, note } = await addNote(source, text);
        await checkNoteRevisionStructure(qpdf, source, bytes);
        assert.equal(await retainsSignedPrefix(new Blob([source]), bytes, new AbortController().signal), true);
        const { diff, xref, prior, snapshot } = await analyze(engine, bytes);
        assert.ok(prior.end === source.length || (prior.end === source.length + 1 && bytes[source.length] === 0x0a));
        assert.equal(appendedRevisionPath(snapshot, prior, source.length, bytes.length)?.length, 1);
        assert.equal(verifiedStickyNoteDelta(diff, note, xref), true);
        assert.equal(verifiedStickyNoteDelta(diff, { ...note, page: note.page - 1 }, xref), false);
        assert.equal(verifiedStickyNoteDelta(diff, { ...note, annotation: note.annotation + 1 }, xref), false);
        source = bytes;
      }
    }
  } finally { await engine.destroy(); }
});

test('refuses edits to a saved note and incomplete, shared or additional object changes', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const source = await noteRevisionSource();
    const { bytes, note } = await addNote(source);
    const { diff, xref } = await analyze(engine, bytes);
    assert.equal(verifiedStickyNoteDelta(diff, note, xref), true);
    const appearance = (changes) => changes.find(({ kind }) => kind === 'stream');
    for (const change of [
      (changes) => { appearance(changes).usageIncomplete = true; },
      (changes) => { appearance(changes).usage.new.push({ parent: note.page, label: 'Resources/XObject/Icon' }); },
      (changes) => { changes.find(({ objectNumber }) => objectNumber === note.page).value.new.entries.Rotate = { t: 'number', v: 180 }; },
      (changes) => {
        changes.find(({ objectNumber }) => objectNumber === note.annotation).value.new.entries.IRT = { t: 'ref', num: 5 };
      },
    ]) {
      const altered = structuredClone(diff);
      change(altered.steps[0].changes);
      assert.equal(verifiedStickyNoteDelta(altered, note, xref), false);
    }
    const second = await addNote(bytes, 'Another new note');
    const two = await analyze(engine, second.bytes, 2);
    assert.equal(verifiedStickyNoteDelta(two.diff, second.note, two.xref), false);

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const ref = pdf.getPage(1).node.Annots().asArray().at(-1);
    const previous = pdf.context.lookup(ref, PDFDict);
    previous.set(name('Contents'), PDFHexString.fromText('An edit to the existing note'));
    const update = appendPdfRevision(bytes, pdf.context, [[ref, previous]]);
    const updated = await analyze(engine, update);
    assert.equal(updated.diff.verdict, 'permitted');
    assert.equal(verifiedStickyNoteDelta(updated.diff, note, updated.xref), false);
  } finally { await engine.destroy(); }
});

test('requires strict source and output and refuses signed, encrypted, XFA and marked inputs', async () => {
  const qpdf = await openQpdf(wasm);
  const plain = await noteRevisionSource();
  const good = await addNote(plain);
  const inputs = await Promise.all([
    readFile(new URL('fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url)),
    readFile(new URL('pdf-password-fixture.pdf', import.meta.url)),
    noteRevisionSource({ xfa: true }),
    noteRevisionSource({ marked: true }),
  ]);
  for (const source of inputs) await assert.rejects(checkNoteRevisionStructure(qpdf, source, good.bytes), /cannot be saved/u);
  const surplusSize = (bytes) => {
    const data = Buffer.from(bytes);
    const tail = data.toString('latin1').lastIndexOf('/Size');
    const count = /\/Size\s+(\d+)/u.exec(data.toString('latin1', tail));
    const number = tail + count[0].lastIndexOf(count[1]);
    const invalid = '9'.repeat(count[1].length);
    assert.notEqual(count[1], invalid);
    data.write(invalid, number, 'latin1');
    return data;
  };
  const exitCode = process.exitCode;
  try {
    await assert.rejects(checkNoteRevisionStructure(qpdf, surplusSize(plain), good.bytes), /structure check/u);
    await assert.rejects(checkNoteRevisionStructure(qpdf, plain, surplusSize(good.bytes)), /structure check/u);
  } finally {
    // QPDF's Emscripten launcher also sets the Node exit code for expected warnings.
    process.exitCode = exitCode;
  }
});
