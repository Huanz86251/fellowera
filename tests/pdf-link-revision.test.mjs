import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { nextPdfRevisionObjectNumber } from '../src/pdf/edit/incremental-revision.js';
import { writeLinkRevision } from '../src/pdf/edit/link-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { appendedRevisionPath } from '../src/pdf/signature-ranges.js';
import { withPdfHeaderPrefix } from './pdf-fixture.mjs';
import { regeneratedLinkPagePdf } from './pdf-link-revision-fixture.mjs';
import { printedWebLinksFixture, printedLinkAddresses as address } from './pdf-printed-web-links-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const first = { rect: [75.04, 700.704, 407.05594, 715.792], href: address.first, text: address.first };
const second = { rect: [75.04, 654.704, 284.17596, 669.792], href: address.second, text: address.second };
const rotated = { rect: [97.04, 566.704, 352.67197, 581.792], href: address.rotated, text: address.rotated };
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const save = (pdf, stream = true) => pdf.save({ useObjectStreams: stream, updateFieldAppearances: false });

function readObjects(qpdf, bytes) {
  qpdf.FS.writeFile('/link-revision-test.pdf', bytes);
  try {
    const code = qpdf.callMain(['/link-revision-test.pdf', '--suppress-recovery', '--json', '--json-key=qpdf', '/link-objects.json']);
    assert.equal(code, 0);
    try { return JSON.parse(qpdf.FS.readFile('/link-objects.json', { encoding: 'utf8' })).qpdf[1]; }
    finally { qpdf.FS.unlink('/link-objects.json'); }
  } finally {
    qpdf.FS.unlink('/link-revision-test.pdf');
  }
}

async function revisionInventory(engine, bytes) {
  const doc = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  try { return await doc.signatures.list(); }
  finally { await doc.close(); }
}

function verifyObjectDelta(before, after, page, links, annotations) {
  const added = new Set(annotations.flatMap((id) => [id, id + 1]).map((id) => `obj:${id} 0 R`));
  const pageKey = `obj:${page}`;
  const former = before[pageKey].value;
  for (const [key, object] of Object.entries(before)) {
    if (key !== 'trailer' && key !== pageKey) assert.deepEqual(after[key], object, key);
  }
  assert.deepEqual(after[pageKey].value, { ...former,
    '/Annots': [...(former['/Annots'] ?? []), ...annotations.map((id) => `${id} 0 R`)] });
  for (const [index, id] of annotations.entries()) {
    const link = links[index];
    const annotation = after[`obj:${id} 0 R`].value;
    assert.deepEqual(annotation, { '/Type': '/Annot', '/Subtype': '/Link', '/P': String(page), '/Rect': link.rect,
      '/Border': [0, 0, 0], '/F': 4, '/Contents': 'u:' + link.text, '/A': `${id + 1} 0 R` });
    assert.deepEqual(after[`obj:${id + 1} 0 R`].value, { '/S': '/URI', '/URI': 'u:' + link.href });
  }
  for (const key of Object.keys(after).filter((key) => !Object.hasOwn(before, key))) {
    assert.ok(added.delete(key) || after[key].stream?.dict?.['/Type'] === '/XRef', key);
  }
  assert.equal(added.size, 0);
}

test('writes deterministic ordered URI annotations to classic and stream histories with or without a prefixed header', async () => {
  const qpdf = await openQpdf(wasm);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const { stream, prefixed } of [
      { stream: false, prefixed: false },
      { stream: true, prefixed: false },
      { stream: false, prefixed: true },
      { stream: true, prefixed: true },
    ]) {
      const pdf = await load(await printedWebLinksFixture());
      await pdf.attach(Uint8Array.from([5, 20, 0, 4]), 'retained-link-source.bin');
      let bytes = await save(pdf, stream);
      if (prefixed) bytes = new Uint8Array(withPdfHeaderPrefix(bytes));
      assert.equal(new TextDecoder().decode(bytes.subarray(-5)), '%%EOF');
      const ordered = [[second, first], [rotated]];
      for (const [index, links] of ordered.entries()) {
        const page = pdf.getPage(index).ref;
        const original = bytes.slice();
        const context = (await load(bytes)).context;
        const next = nextPdfRevisionObjectNumber(bytes, context);
        if (stream) assert.ok(next > context.largestObjectNumber + 1, 'Account for xref/ObjStm references outside PDF-lib context.');
        const previous = await revisionInventory(engine, bytes);
        assert.equal(previous.chainValid, true);
        const written = await writeLinkRevision(qpdf, bytes, { page: page.objectNumber, links });
        assert.deepEqual(bytes, original);
        assert.deepEqual(written.bytes.subarray(0, bytes.length), original);
        assert.equal(written.bytes[bytes.length], 10);
        assert.deepEqual(written.annotations, links.map((_, offset) => next + 2 * offset));
        assert.deepEqual(await writeLinkRevision(qpdf, bytes, { page: page.objectNumber, links }), written);
        const current = await revisionInventory(engine, written.bytes);
        const old = previous.revisions.at(-1);
        const end = current.revisions[old.index].end;
        assert.ok(end === old.end || (end === old.end + 1 && written.bytes[old.end] === 10));
        const append = appendedRevisionPath(current, { ...old, end }, bytes.length, written.bytes.length);
        assert.equal(current.chainValid, true);
        assert.equal(append?.length, 1);
        assert.equal(append[0].end, written.bytes.length);
        verifyObjectDelta(readObjects(qpdf, bytes), readObjects(qpdf, written.bytes), page, links, written.annotations);
        const reopened = await load(written.bytes);
        const found = reopened.getPage(index).node.Annots().asArray().slice(-links.length);
        assert.deepEqual(found, written.annotations.map((id) => PDFRef.of(id)));
        assert.equal(reopened.getForm().getTextField('Retained ID').getText(), 'LINK-007');
        assert.deepEqual(reopened.getPages().map((sheet) => sheet.ref), pdf.getPages().map((sheet) => sheet.ref));
        assert.equal(reopened.getPage(1).getRotation().angle, 90);
        assert.deepEqual(reopened.getPage(1).getCropBox(), pdf.getPage(1).getCropBox());
        bytes = written.bytes;
      }
    }
  } finally { await engine.destroy(); }
});

test('rejects a stale page, an off-crop region, an ambiguous target and any overlapping selection', async () => {
  const qpdf = await openQpdf(wasm);
  const bytes = await printedWebLinksFixture();
  const pdf = await load(bytes);
  const p1 = pdf.getPage(0).ref.objectNumber;
  const p2 = pdf.getPage(1).ref.objectNumber;
  const run = (page, links) => writeLinkRevision(qpdf, bytes, { page, links });
  await assert.rejects(run(9999, [first]), /page could not be verified/u);
  await assert.rejects(run(p2, [{ ...rotated, rect: [20, 560, 100, 580] }]), /area changed/u);
  await assert.rejects(run(p1, [{ ...first, href: address.second }]), /web address could not be verified/u);
  await assert.rejects(run(p1, [{ ...first, href: 'javascript:void(0)', text: 'javascript:void(0)' }]), /web address/u);
  await assert.rejects(run(p1, [first, first]), /overlaps/u);
  await assert.rejects(run(p1, [{ ...first, rect: [76, 563, 178, 574] }]), /overlaps/u);
  await assert.rejects(run(p1, [{ ...first, rect: [76, 79, 178, 86] }]), /overlaps/u);
  await assert.rejects(run(p1, Array.from({ length: 65 }, () => first)), /unavailable/u);
});

test('extends the active nonzero-generation link page after an earlier revision', async () => {
  const qpdf = await openQpdf(wasm);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const stream of [false, true]) {
      const source = await regeneratedLinkPagePdf({ stream });
      const original = source.slice();
      const before = readObjects(qpdf, source);
      const pdf = await load(source);
      const page = pdf.getPage(0).ref;
      assert.equal(page.generationNumber, 1);
      const base = await revisionInventory(engine, source);
      assert.ok(base.chainValid);
      assert.equal(base.revisions.length, 2);

      const written = await writeLinkRevision(qpdf, source, { page: page.objectNumber, links: [first] });
      assert.deepEqual(written.bytes.subarray(0, source.length), original);
      assert.deepEqual(source, original);
      verifyObjectDelta(before, readObjects(qpdf, written.bytes), page, [first], written.annotations);
      const history = await revisionInventory(engine, written.bytes);
      assert.ok(history.chainValid);
      const earlier = base.revisions.at(-1);
      const end = history.revisions[earlier.index].end;
      assert.ok(end === earlier.end || end === earlier.end + 1 && source.length === earlier.end && written.bytes[end - 1] === 10);
      assert.equal(appendedRevisionPath(history, { ...earlier, end }, source.length, written.bytes.length)?.length, 1);

      const reopened = await load(written.bytes);
      assert.equal(reopened.getPage(0).ref, page);
      assert.equal(reopened.getPage(1).getRotation().angle, 180);
      assert.equal(reopened.getForm().getTextField('Retained ID').getText(), 'LINK-007');
      const bookmark = reopened.catalog.lookup(name('Outlines')).lookup(name('First'));
      assert.equal(bookmark.lookup(name('Dest')).get(0), page);
    }
  } finally { await engine.destroy(); }
});

test('rejects an existing overlapping quadrilateral and uncertain indirect annotation ownership', async () => {
  const qpdf = await openQpdf(wasm);
  const pdf = await load(await printedWebLinksFixture());
  const page = pdf.getPage(0);
  const params = { page: page.ref.objectNumber, links: [first] };
  const annotations = page.node.Annots();
  const prior = annotations.lookup(0);
  prior.set(name('QuadPoints'), pdf.context.obj([75, 718, 407, 718, 75, 700, 407, 700]));
  await assert.rejects(writeLinkRevision(qpdf, await save(pdf), params), /overlaps/u);
  prior.delete(name('QuadPoints'));
  page.node.set(name('Annots'), pdf.context.register(annotations));
  await assert.rejects(writeLinkRevision(qpdf, await save(pdf), params), /annotation areas could not be verified/u);
});

test('refuses signed, encrypted, XFA and marked sources instead of creating a link revision', async () => {
  const qpdf = await openQpdf(wasm);
  const bytes = await printedWebLinksFixture();
  const pdf = await load(bytes);
  const page = pdf.getPage(0);
  const params = { page: page.ref.objectNumber, links: [first] };
  for (const fixture of ['fixtures/pdf-certificate-signatures/approved.pdf', 'pdf-password-fixture.pdf']) {
    const original = new Uint8Array(await readFile(new URL(fixture, import.meta.url)));
    await assert.rejects(writeLinkRevision(qpdf, original, params), /cannot be saved/u);
  }
  const form = pdf.getForm().acroForm.dict;
  form.set(name('XFA'), pdf.context.obj([]));
  await assert.rejects(writeLinkRevision(qpdf, await save(pdf), params), /cannot be saved/u);
  form.delete(name('XFA'));
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Redact', Rect: [48, 126, 150, 148] })));
  await assert.rejects(writeLinkRevision(qpdf, await save(pdf), params), /redaction marks/u);
});
