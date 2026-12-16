import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { writeCropRevision } from '../src/pdf/edit/crop-revision.js';
import { writeRotationRevision } from '../src/pdf/edit/rotation-revision.js';
import { cropPdfPages, inspectPageCrops } from '../src/pdf/page-crop-file.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { withClosingComments, withPdfHeaderCommentAtObjectOffset, withPdfHeaderPrefix } from './pdf-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

async function source({ stream, redaction, xfa } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const first = pdf.addPage([360, 480]);
  const second = pdf.addPage([320, 510]);
  first.drawText('First editable sheet', { x: 32, y: 420 });
  second.drawText('Second editable sheet', { x: 32, y: 420 });
  first.setCropBox(8, 16, 340, 440);
  second.setRotation(degrees(180));
  pdf.catalog.Pages().set(name('Rotate'), context.obj(90));
  await pdf.attach(new Uint8Array([5, 20, 0, 4]), 'reading-notes.bin');
  const field = pdf.getForm().createTextField('Client');
  field.addToPage(first, { x: 32, y: 340, width: 180, height: 30 });
  field.setText('00000454');
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 392, 180, 420],
    A: { S: 'URI', URI: PDFString.of('https://example.test/read') } }));
  first.node.addAnnot(link);
  if (redaction) second.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Redact', Rect: [32, 54, 100, 68] })));
  pdf.getForm().updateFieldAppearances();
  if (xfa) pdf.getForm().acroForm.dict.set(name('XFA'), context.obj([]));
  return { bytes: await pdf.save({ useObjectStreams: Boolean(stream), updateFieldAppearances: false }), refs: [first.ref, second.ref] };
}

function qpdfObjects(qpdf, bytes) {
  qpdf.FS.writeFile('/sample.pdf', bytes);
  try {
    assert.equal(qpdf.callMain(['/sample.pdf', '--suppress-recovery', '--json', '--json-key=qpdf', '/objects.json']), 0);
    const { qpdf: [, objects] } = JSON.parse(qpdf.FS.readFile('/objects.json', { encoding: 'utf8' }));
    return objects;
  } finally { qpdf.FS.unlink('/sample.pdf'); }
}

function readRevision(bytes, stream, offsetOrigin = 0) {
  const match = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(new TextDecoder('latin1').decode(bytes.subarray(-4096)));
  assert.ok(match);
  const offset = Number(match[1]);
  const section = new TextDecoder('latin1').decode(bytes.subarray(offset + offsetOrigin));
  assert.match(section, stream ? /^\d+ 0 obj\s*<<[\s\S]*?\/Type \/XRef[\s\S]*?\bstream\r?\n/u : /^xref\s/u);
  return { offset, previous: Number(/\/Prev\s+(\d+)/u.exec(section)?.[1]) };
}

test('appends two strict consecutive rotation revisions and updates only the selected physical page objects', async () => {
  const qpdf = await openQpdf(wasm);
  for (const stream of [false, true]) {
    const { bytes, refs } = await source({ stream });
    let prior = bytes;
    for (const rotations of [[180, 270], [270, 270]]) {
      const priorIndex = readRevision(prior, stream);
      const before = qpdfObjects(qpdf, prior);
      const revised = await writeRotationRevision(qpdf, prior, refs.map(({ objectNumber }, index) => ({ number: objectNumber, rotation: rotations[index] })));
      assert.deepEqual(revised.subarray(0, prior.length), prior);
      assert.equal(readRevision(revised, stream).previous, priorIndex.offset);
      const after = qpdfObjects(qpdf, revised);
      for (const [key, object] of Object.entries(before)) {
        if (key === 'trailer') continue;
        const page = refs.findIndex((ref) => key === `obj:${ref}`);
        assert.deepEqual(after[key], page < 0 ? object : { value: { ...object.value, '/Rotate': rotations[page] } });
      }
      const reopened = await PDFDocument.load(revised, { updateMetadata: false });
      assert.deepEqual(reopened.getPages().map((page) => page.getRotation().angle), rotations);
      assert.equal(reopened.getForm().getTextField('Client').getText(), '00000454');
      assert.deepEqual(reopened.getPage(0).getCropBox(), { x: 8, y: 16, width: 340, height: 440 });
      prior = revised;
    }
  }
});

test('appends a strict revision when a classic trailer precedes a long comment block', async () => {
  const qpdf = await openQpdf(wasm);
  const { bytes, refs } = await source();
  const padded = new Uint8Array(withClosingComments(bytes));
  assert.ok(qpdfObjects(qpdf, padded).trailer);
  let input = padded;
  for (const angle of [180, 270]) {
    const previous = readRevision(input, false).offset;
    const output = await writeRotationRevision(qpdf, input,
      refs.map(({ objectNumber }, index) => ({ number: objectNumber, rotation: index === 0 ? angle : 180 })));
    assert.deepEqual(output.subarray(0, input.length), input);
    assert.equal(readRevision(output, false).previous, previous);
    const reopened = await PDFDocument.load(output, { updateMetadata: false });
    assert.deepEqual(reopened.getPages().map((page) => page.getRotation().angle), [angle, 180]);
    assert.equal(reopened.getForm().getTextField('Client').getText(), '00000454');
    input = output;
  }
});

test('keeps header-relative cross-reference offsets through consecutive rotations', async () => {
  const qpdf = await openQpdf(wasm);
  const preface = Buffer.from('% Local output preface\r\n');
  for (const stream of [false, true]) {
    const { bytes, refs } = await source({ stream });
    for (const original of [withPdfHeaderPrefix(bytes), withPdfHeaderPrefix(bytes, preface), withPdfHeaderCommentAtObjectOffset(bytes)]) {
      const offsetOrigin = original.length - bytes.length;
      let prior = new Uint8Array(original);
      for (const angle of [180, 270]) {
        const previous = readRevision(prior, stream, offsetOrigin).offset;
        const revised = await writeRotationRevision(qpdf, prior,
          refs.map(({ objectNumber }, index) => ({ number: objectNumber, rotation: index ? 180 : angle })));
        assert.deepEqual(revised.subarray(0, prior.length), prior);
        assert.equal(readRevision(revised, stream, offsetOrigin).previous, previous);
        const reopened = await PDFDocument.load(revised, { updateMetadata: false });
        assert.deepEqual(reopened.getPages().map((page) => page.getRotation().angle), [angle, 180]);
        assert.equal(reopened.getForm().getTextField('Client').getText(), '00000454');
        prior = revised;
      }
    }
  }
});

test('refuses protected, marked for redaction, XFA, stale and unchanged copies', async () => {
  const qpdf = await openQpdf(wasm);
  const signed = new URL('./fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url);
  const encrypted = new URL('./pdf-password-fixture.pdf', import.meta.url);
  for (const protectedPdf of [signed, encrypted]) {
    await assert.rejects(writeRotationRevision(qpdf, new Uint8Array(await readFile(protectedPdf)), []), /cannot be saved/u);
  }
  for (const kind of ['redaction', 'xfa']) {
    const { bytes, refs } = await source({ [kind]: true });
    await assert.rejects(writeRotationRevision(qpdf, bytes, refs.map(({ objectNumber }) => ({ number: objectNumber, rotation: 270 }))), /cannot be saved/u);
  }
  const { bytes, refs } = await source();
  const original = refs.map(({ objectNumber }, index) => ({ number: objectNumber, rotation: (index + 1) * 90 }));
  await assert.rejects(writeRotationRevision(qpdf, bytes, original), /no new rotation/u);
  await assert.rejects(writeRotationRevision(qpdf, bytes, original.reverse()), /original page layout changed/u);
});

test('appends a single reviewed crop while preserving inherited geometry and neighboring objects', async () => {
  const qpdf = await openQpdf(wasm);
  for (const stream of [false, true]) {
    const { bytes, refs } = await source({ stream });
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const [first, second] = pdf.getPages();
    const parent = pdf.catalog.Pages();
    parent.set(name('CropBox'), first.node.get(name('CropBox')));
    parent.set(name('Resources'), first.node.get(name('Resources')));
    first.node.delete(name('CropBox'));
    first.node.delete(name('Resources'));
    first.node.set(name('UserUnit'), pdf.context.obj(1.25));
    second.setCropBox(12, 18, 300, 470);
    const thumb = pdf.context.register(pdf.context.flateStream(new Uint8Array([120]), {
      Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    for (const page of [first, second]) page.node.set(name('Thumb'), thumb);
    const input = await pdf.save({ useObjectStreams: stream, updateFieldAppearances: false });
    const original = await writeRotationRevision(qpdf, input,
      refs.map(({ objectNumber }, index) => ({ number: objectNumber, rotation: index ? 270 : 90 })));
    const before = qpdfObjects(qpdf, original);
    const previous = readRevision(original, stream).offset;
    const changes = [
      { page: 1, box: { x: 10, y: 10, width: 530, height: 405 } },
      { page: 2, box: { x: 10, y: 15, width: 445, height: 275 } },
    ];
    for (const change of changes) {
      const ordinary = await cropPdfPages(original, [change]);
      assert.equal(ordinary.status, 'ready');
      assert.notDeepEqual(ordinary.bytes.subarray(0, original.length), original);
      const output = await writeCropRevision(qpdf, original, change);
      assert.deepEqual(output.subarray(0, original.length), original);
      assert.equal(readRevision(output, stream).previous, previous);
      const after = qpdfObjects(qpdf, output);
      const updated = `obj:${refs[change.page - 1]}`;
      const expectedBox = change.page === 1 ? [16, 24, 340, 448] : [22, 33, 297, 478];
      for (const [key, object] of Object.entries(before)) {
        if (key === 'trailer') continue;
        if (key !== updated) assert.deepEqual(after[key], object);
        else {
          const { '/Thumb': thumbnail, ...page } = object.value;
          assert.equal(thumbnail, String(thumb));
          assert.deepEqual(after[key].value, { ...page, '/CropBox': expectedBox });
        }
      }
      const reopened = await PDFDocument.load(output, { updateMetadata: false });
      const measured = await PDFDocument.load(ordinary.bytes, { updateMetadata: false });
      assert.deepEqual(reopened.getPages().map((page) => page.getCropBox()), measured.getPages().map((page) => page.getCropBox()));
      assert.equal(reopened.getForm().getTextField('Client').getText(), '00000454');
    }
  }
});

test('refuses history crops that cross visible annotations or fail the existing revision eligibility', async () => {
  const qpdf = await openQpdf(wasm);
  const change = { page: 1, box: { x: 0, y: 0, width: 60, height: 60 } };
  for (const path of ['./fixtures/pdf-certificate-signatures/approved.pdf', './pdf-password-fixture.pdf']) {
    const bytes = await readFile(new URL(path, import.meta.url));
    await assert.rejects(writeCropRevision(qpdf, bytes, change), /cannot be saved/u);
  }
  const redaction = await source({ redaction: true });
  await assert.rejects(writeCropRevision(qpdf, redaction.bytes, change), /with redaction marks/u);
  const xfa = await source({ xfa: true });
  await assert.rejects(writeCropRevision(qpdf, xfa.bytes, change), /cannot be saved/u);
  const { bytes } = await source();
  assert.deepEqual(await cropPdfPages(bytes, [change]), { status: 'annotation-crop', page: 1 });
  await assert.rejects(writeCropRevision(qpdf, bytes, change), /crop could not be verified/u);
  await assert.rejects(writeCropRevision(qpdf, bytes, { ...change, page: 3 }), /page range changed/u);
  const { pages } = await inspectPageCrops(bytes);
  await assert.rejects(writeCropRevision(qpdf, bytes, { ...change, box: pages[0].frame }), /crop could not be verified/u);
});

test('appends one terminal revision for a verified single-page turn followed by its reviewed crop', async () => {
  const qpdf = await openQpdf(wasm);
  for (const stream of [false, true]) {
    const { bytes, refs } = await source({ stream });
    const layout = [90, 270].map((rotation, index) => ({ number: refs[index].objectNumber, rotation }));
    const original = await writeRotationRevision(qpdf, bytes, layout);
    const inherited = { page: 1, objectNumber: refs[0].objectNumber, before: 90, after: 180 };
    const change = { page: 1, box: { x: 10, y: 14, width: 320, height: 408 } };
    const intermediate = await writeRotationRevision(qpdf, original, [{ ...layout[0], rotation: 180 }, layout[1]]);
    const reviewed = await cropPdfPages(intermediate, [change]);
    assert.equal(reviewed.status, 'ready');
    const saved = await writeCropRevision(qpdf, original, change, inherited);
    assert.deepEqual(saved.subarray(0, original.length), original);
    assert.equal(readRevision(saved, stream).previous, readRevision(original, stream).offset);
    const before = qpdfObjects(qpdf, original);
    const after = qpdfObjects(qpdf, saved);
    for (const [key, object] of Object.entries(before)) {
      if (key === 'trailer') continue;
      assert.deepEqual(after[key], key === `obj:${refs[0]}` ?
        { value: { ...object.value, '/Rotate': 180, '/CropBox': [18, 30, 338, 438] } } : object);
    }
    const reopened = await PDFDocument.load(saved, { updateMetadata: false });
    const comparator = await PDFDocument.load(reviewed.bytes, { updateMetadata: false });
    assert.deepEqual(reopened.getPages().map((page) => page.getCropBox()), comparator.getPages().map((page) => page.getCropBox()));
    assert.deepEqual(reopened.getPages().map((page) => page.getRotation().angle), [180, 270]);
    assert.equal(reopened.getForm().getTextField('Client').getText(), '00000454');
    for (const stale of [{ page: 2 }, { objectNumber: refs[1].objectNumber }, { before: 180 }, { after: 270 }, { after: 450 }]) {
      await assert.rejects(writeCropRevision(qpdf, original, change, { ...inherited, ...stale }), /original page rotation/u);
    }
    const crossing = { page: 1, box: { x: 10, y: 14, width: 32, height: 40 } };
    await assert.rejects(writeCropRevision(qpdf, original, crossing, inherited), /crop could not be verified/u);
  }
});
