import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFCrossRefStream, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFRef, PDFString, PDFTrailer, StandardFonts } from 'pdf-lib';
import { completePlainFormResources, completeProtectedFormResources } from '../src/pdf/edit/form-resources.js';
import { protectionArgs } from '../src/pdf/protection.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { readPreviousCrossReference } from '../src/pdf/revision-reference.js';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const open = bytes => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function source({ stream = false, fields = false, signed = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage([432, 576]).drawText('Retain page and font resources', { x: 32, y: 500 });
  const { context, catalog } = pdf;
  const form = context.obj({ DA: PDFString.of('/Helv 12 Tf 0 g'), DR: { Font: {} }, ...(fields && { Fields: [] }) });
  catalog.set(name('AcroForm'), stream ? context.register(form) : form);
  if (signed) catalog.set(name('Perms'), context.obj({ DocMDP: context.register(context.obj({ Type: 'Sig', ByteRange: [0, 120, 160, 20] })) }));
  return pdf.save({ useObjectStreams: stream, updateFieldAppearances: false });
}

test('completes the empty form resources in a new revision for both cross-reference formats', async () => {
  const qpdf = await openQpdf(wasm);
  for (const stream of [false, true]) {
    const original = await source({ stream });
    const before = await PDFDocument.load(original, { updateMetadata: false });
    const result = await completePlainFormResources(original);
    assert.deepEqual(result.subarray(0, original.length), original);
    assert.ok(result.length > original.length);
    const reopened = await PDFDocument.load(result, { updateMetadata: false });
    assert.equal(String(reopened.getPage(0).ref), String(before.getPage(0).ref));
    const form = reopened.catalog.lookup(name('AcroForm'));
    assert.equal(form.lookup(name('Fields'), PDFArray).size(), 0);
    assert.equal(form.lookup(name('DA')).decodeText(), '/Helv 12 Tf 0 g');
    assert.deepEqual(form.keys().map(String).sort(), ['/DA', '/DR', '/Fields']);
    qpdf.FS.writeFile('/patched.pdf', result);
    assert.equal(qpdf.callMain(['/patched.pdf', '--suppress-recovery', '--check']), 0);
    assert.equal(await completePlainFormResources(result), result);
  }
});

test('leaves an existing field array and signed bytes intact', async () => {
  for (const original of [await source({ fields: true }), await source({ signed: true })]) {
    assert.equal(await completePlainFormResources(original), original);
  }
});

async function nativeFontFixture({ fields = false, signed = false, valid = false, literal = PDFRef.of(0),
  defaultAppearance = '/Helv 12 Tf 0 g', shared = false, indirectResources = false, liveField = false } = {}) {
  const pdf = await open(await source({ fields, signed }));
  const { context, catalog } = pdf;
  context.trailerInfo.ID = context.obj([
    PDFHexString.of('122AA98BCD43378BC12991AFEEAEE047'), PDFHexString.of('7F6E27B6113D580D8CD03B49C31B67AA'),
  ]);
  const form = catalog.lookup(name('AcroForm'), PDFDict);
  form.set(name('DA'), PDFString.of(defaultAppearance));
  const font = valid || liveField ? await pdf.embedFont(StandardFonts.Helvetica) : undefined;
  const fonts = form.lookup(name('DR'), PDFDict).lookup(name('Font'), PDFDict);
  fonts.set(name('Helv'), valid ? font.ref : literal);
  if (indirectResources) form.lookup(name('DR'), PDFDict).set(name('Font'), context.register(fonts));
  if (shared) {
    const ref = context.register(form);
    catalog.set(name('AcroForm'), ref);
    pdf.getPage(0).node.set(name('OtherFormOwner'), ref);
  }
  if (liveField) {
    const field = pdf.getForm().createTextField('Retained ID');
    field.setText('ARCHIVE-197');
    field.addToPage(pdf.getPage(0), { x: 52, y: 310, width: 140, height: 26, font });
    field.acroField.dict.delete(name('DA'));
    for (const { dict } of field.acroField.getWidgets()) dict.delete(name('DA'));
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

async function reserveXrefStream(bytes, objectNumber) {
  const { context } = await open(bytes);
  const { previous } = readPreviousCrossReference(bytes, context);
  const offset = bytes.length + 1;
  const section = PDFCrossRefStream.create(context.obj({ ...context.trailerInfo, Prev: previous, Size: objectNumber + 1 }));
  section.addUncompressedEntry(PDFRef.of(objectNumber), offset);
  const stream = new Uint8Array(section.sizeInBytes());
  section.copyBytesInto(stream, 0);
  return Buffer.concat([bytes, Buffer.from(`\n${objectNumber} 0 obj\n`), stream,
    Buffer.from(`\nendobj\n${PDFTrailer.forLastCrossRefSectionOffset(offset)}\n`)]);
}

test('writes a valid Helvetica resource in one classic append and completes missing Fields', async () => {
  const input = await nativeFontFixture();
  const before = await open(input);
  const prior = readPreviousCrossReference(input, before.context);
  assert.equal(prior.stream, false);
  const result = await completePlainFormResources(input);
  assert.equal(Buffer.compare(result.subarray(0, input.length), input), 0);
  const verified = await open(result);
  const form = verified.catalog.lookup(name('AcroForm'), PDFDict);
  const fonts = form.lookup(name('DR'), PDFDict).lookup(name('Font'), PDFDict);
  const fontRef = fonts.get(name('Helv'));
  assert.equal(fontRef, PDFRef.of(prior.size));
  const helvetica = fonts.lookup(name('Helv'), PDFDict);
  assert.equal(helvetica.get(name('Type')), name('Font'));
  assert.equal(helvetica.get(name('Subtype')), name('Type1'));
  assert.equal(helvetica.get(name('BaseFont')), name('Helvetica'));
  assert.equal(helvetica.get(name('Encoding')), name('WinAnsiEncoding'));
  assert.equal(form.lookup(name('Fields'), PDFArray).size(), 0);
  assert.equal(form.lookup(name('DA')).decodeText(), '/Helv 12 Tf 0 g');
  assert.equal(verified.context.trailerInfo.Root, before.context.trailerInfo.Root);
  assert.equal(String(verified.context.trailerInfo.ID), String(before.context.trailerInfo.ID));
  assert.equal(verified.getPage(0).ref, before.getPage(0).ref);
  assert.equal(await completePlainFormResources(result), result);
  const qpdf = await openQpdf(wasm);
  qpdf.FS.writeFile('/font.pdf', result);
  assert.deepEqual(qpdf.withDiagnostics(['/font.pdf', '--suppress-recovery', '--check']), { status: 0, stderr: '' });
});

test('repairs the previous empty form publication without reusing its reserved xref-stream object', async () => {
  const input = await reserveXrefStream(await nativeFontFixture({ fields: true }), 512);
  const before = await open(input);
  const prior = readPreviousCrossReference(input, before.context);
  assert.equal(prior.stream, true);
  assert.equal(prior.size, 513);
  assert.ok(before.context.largestObjectNumber < 512);
  const result = await completePlainFormResources(input);
  assert.equal(Buffer.compare(result.subarray(0, input.length), input), 0);
  const reopened = await open(result);
  const revision = readPreviousCrossReference(result, reopened.context);
  assert.equal(revision.stream, true);
  assert.equal(revision.size, 515);
  assert.match(Buffer.from(result.subarray(revision.previous, revision.previous + 20)).toString('latin1'), /^514 0 obj\b/u);
  const form = reopened.catalog.lookup(name('AcroForm'), PDFDict);
  const fonts = form.lookup(name('DR'), PDFDict).lookup(name('Font'), PDFDict);
  assert.equal(fonts.get(name('Helv')), PDFRef.of(513));
  assert.equal(fonts.lookup(name('Helv'), PDFDict).get(name('BaseFont')), name('Helvetica'));
  assert.equal(form.lookup(name('Fields'), PDFArray).size(), 0);
  assert.equal(reopened.context.trailerInfo.Root, before.context.trailerInfo.Root);
  assert.equal(String(reopened.context.trailerInfo.ID), String(before.context.trailerInfo.ID));
  assert.equal(await completePlainFormResources(result), result);
  const qpdf = await openQpdf(wasm);
  for (const bytes of [input, result]) {
    qpdf.FS.writeFile('/reserved.pdf', bytes);
    assert.deepEqual(qpdf.withDiagnostics(['/reserved.pdf', '--suppress-recovery', '--check']), { status: 0, stderr: '' });
  }
});

test('preserves valid inherited resources and declines unverified or signed native font shapes', async () => {
  for (const options of [
    { valid: true }, { valid: true, liveField: true }, { liveField: true }, { signed: true }, { shared: true },
    { defaultAppearance: '/Helv 10 Tf 0 g' }, { literal: PDFNull }, { literal: PDFRef.of(0, 1) }, { indirectResources: true },
  ]) {
    const input = await nativeFontFixture({ fields: true, ...options });
    assert.equal(await completePlainFormResources(input), input);
  }
});

test('completes an encrypted resource dictionary with its original recipient and owner permissions', async () => {
  const qpdf = await openQpdf(wasm);
  const user = 'fixture-panel-reader';
  const owner = 'fixture-panel-owner';
  qpdf.FS.writeFile('/original.pdf', await source());
  assert.equal(qpdf.callMain(['/original.pdf', ...protectionArgs({ openPassword: user, ownerPassword: owner,
    edit: 'comments', print: 'low', copy: false }), '/protected.pdf']), 0);
  const result = completeProtectedFormResources(qpdf, qpdf.FS.readFile('/protected.pdf'), user);
  qpdf.FS.writeFile('/completed.pdf', result);

  const read = (path, password, keys) => {
    const status = qpdf.callMain([path, '--password=' + password, '--suppress-password-recovery', '--json',
      ...keys.map((key) => '--json-key=' + key), '/report.json']);
    assert.equal(status, 0);
    return JSON.parse(qpdf.FS.readFile('/report.json', { encoding: 'utf8' }));
  };
  const before = read('/protected.pdf', user, ['encrypt']).encrypt;
  const after = read('/completed.pdf', user, ['encrypt', 'qpdf']);
  assert.equal(after.encrypt.encrypted, true);
  assert.equal(after.encrypt.userpasswordmatched, true);
  assert.deepEqual(after.encrypt.capabilities, before.capabilities);
  assert.deepEqual(after.encrypt.parameters, before.parameters);
  assert.equal(read('/completed.pdf', owner, ['encrypt']).encrypt.ownerpasswordmatched, true);
  const objects = after.qpdf[1];
  const root = objects['obj:' + objects.trailer.value['/Root']].value;
  assert.deepEqual(root['/AcroForm']['/Fields'], []);
});
