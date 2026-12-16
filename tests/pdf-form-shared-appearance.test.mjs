import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFRef, PDFString, StandardFonts, degrees, decodePDFRawStream, drawObject, popGraphicsState,
  pushGraphicsState, translate } from 'pdf-lib';
import { prepareSharedFormAppearances, prepareSharedFormWidgetAppearances } from '../src/pdf/edit/form-shared-appearance.js';
import { prepareProtectedFormWidgetAppearances } from '../src/pdf/edit/form-protected-widget-appearance.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';

const name = PDFName.of;
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
const save = (pdf) => pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const widget = (field) => field.acroField.getWidgets()[0].dict;
const appearanceOf = (field) => widget(field).lookup(name('AP'));
const nativeRef = (field) => ({ kind: 'objectNumber', objectNumber: field.ref.objectNumber });
const pdfName = (value) => value.toString();
const modeState = (ap, key) => {
  const raw = ap.get(name(key));
  if (!raw) return null;
  const resolved = ap.context.lookup(raw);
  if (resolved.getContents) return streamState(ap.context, raw);
  return Object.fromEntries(resolved.entries().map(([state, ref]) => [state.decodeText(), streamState(ap.context, ref)]));
};

function streamState(context, ref) {
  const stream = context.lookup(ref);
  const resources = stream.dict.lookup(name('Resources'));
  const fonts = resources.lookup(name('Font'));
  return { ref: pdfName(ref), program: digest(decodePDFRawStream(stream).decode()), fonts: pdfName(fonts) };
}

async function syntheticForm(alias = 'dictionary') {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const pages = Array.from({ length: 3 }, () => pdf.addPage([380, 480]));
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const courier = await pdf.embedFont(StandardFonts.Courier);
  const target = form.createTextField('Dispatch code');
  const readOnly = form.createTextField('Filed copy');
  const route = form.createDropdown('Route');
  target.setText('ORIGINAL70');
  readOnly.setText('ORIGINAL70');
  readOnly.enableReadOnly();
  route.setOptions(['Queue', 'Station']);
  route.select('Queue');
  const box = (y) => ({ x: 42, y, width: 190, height: 28, font, borderWidth: .8 });
  target.addToPage(pages[0], box(350));
  readOnly.addToPage(pages[1], box(350));
  route.addToPage(pages[0], box(280));
  pages[0].drawText('Dispatch form', { x: 42, y: 430, size: 15, font });
  pages[1].drawText('Filed copy', { x: 42, y: 430, size: 15, font });
  pages[2].drawText('Archived artwork', { x: 42, y: 430, size: 15, font });
  form.updateFieldAppearances(font);
  const main = appearanceOf(target);
  const normal = main.get(name('N'));
  const stream = context.lookup(normal);
  const resources = stream.dict.lookup(name('Resources'));
  resources.set(name('Font'), context.register(resources.lookup(name('Font'))));
  stream.dict.set(name('Resources'), context.register(resources));
  const down = context.register(context.flateStream('BT /OldFont 12 Tf 8 8 Td (Pressed) Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 190, 28], Resources: { Font: { OldFont: courier.ref } },
  }));
  main.set(name('R'), down);
  main.set(name('D'), context.obj({ Pressed: alias === 'state' ? normal : down }));
  if (alias === 'dictionary') {
    const shared = context.register(main);
    widget(target).set(name('AP'), shared);
    widget(readOnly).set(name('AP'), shared);
  }
  const artwork = alias === 'artwork' ? normal : appearanceOf(readOnly).get(name('N'));
  pages[2].node.setXObject(name('ArchivedCopy'), artwork);
  pages[2].pushOperators(pushGraphicsState(), translate(42, 350), drawObject('ArchivedCopy'), popGraphicsState());
  const fixed = new Date('2026-01-01T00:00:00Z');
  pdf.setCreationDate(fixed);
  pdf.setModificationDate(fixed);
  return pdf;
}

async function mergedSameNameForm() {
  const pdf = await syntheticForm('dictionary');
  const form = pdf.getForm();
  const first = form.getTextField('Dispatch code');
  const second = form.createTextField('Separate terminal');
  second.setText(first.getText());
  const page = pdf.getPage(1);
  second.addToPage(page, { x: 42, y: 260, width: 190, height: 28 });
  const placement = widget(second);
  const merged = second.acroField.dict;
  const oldRef = pdf.context.getObjectRef(placement);
  const annots = page.node.Annots();
  for (const [key, value] of placement.entries()) if (key !== name('Parent')) merged.set(key, value);
  merged.delete(name('Kids'));
  merged.set(name('T'), PDFString.of('Dispatch code'));
  merged.set(name('AP'), widget(first).get(name('AP')));
  annots.set(annots.asArray().indexOf(oldRef), second.ref);
  return { pdf, first, second, page };
}

function facts(pdf) {
  const form = pdf.getForm();
  const target = appearanceOf(form.getTextField('Dispatch code'));
  const readOnly = appearanceOf(form.getTextField('Filed copy'));
  const artwork = pdf.getPage(2).node.Resources().lookup(name('XObject')).get(name('ArchivedCopy'));
  return { normal: modeState(target, 'N'), rollover: modeState(target, 'R'), pressed: modeState(target, 'D'),
    readOnly: modeState(readOnly, 'N'), readOnlyRollover: modeState(readOnly, 'R'), readOnlyPressed: modeState(readOnly, 'D'),
    artwork: streamState(pdf.context, artwork) };
}

async function fill(bytes, engine) {
  const doc = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  try {
    const { fields } = await doc.forms.list();
    const text = fields.find(({ name }) => name === 'Dispatch code');
    const route = fields.find(({ name }) => name === 'Route');
    assert.equal(fields.find(({ name }) => name === 'Filed copy').readOnly, true);
    await doc.apply({ ops: [
      { type: 'forms.setValue', field: text.ref, value: { value: 'STATION128' } },
      { type: 'forms.setValue', field: route.ref, value: { value: 'Station' } },
    ] });
    return await doc.download({ mode: 'rewrite' });
  } finally { await doc.close(); }
}

test('isolates only the written normal appearance across native form, state and artwork aliases', async (t) => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  try {
    for (const alias of ['dictionary', 'state', 'artwork']) await t.test(alias, async () => {
      const source = await syntheticForm(alias);
      const form = source.getForm();
      const target = form.getTextField('Dispatch code');
      const refs = [nativeRef(target), nativeRef(form.getDropdown('Route'))];
      const bytes = await save(source);
      const before = facts(await load(bytes));
      const originalSha = digest(bytes);
      const prepared = await prepareSharedFormAppearances(bytes, refs, undefined, 1024 * 1024);
      assert.equal(digest(bytes), originalSha);
      const { normal: separated, ...retained } = facts(await load(prepared));
      const { normal: original, ...originalRetained } = before;
      assert.notEqual(separated.ref, original.ref);
      assert.deepEqual({ ...separated, ref: original.ref }, original);
      assert.deepEqual(retained, originalRetained);
      assert.equal(await prepareSharedFormAppearances(prepared, refs), prepared);
      const output = await fill(prepared, engine);
      const pdf = await load(output);
      assert.equal(pdf.getForm().getTextField('Dispatch code').getText(), 'STATION128');
      assert.deepEqual(pdf.getForm().getDropdown('Route').getSelected(), ['Station']);
      assert.equal(pdf.getForm().getTextField('Filed copy').getText(), 'ORIGINAL70');
      const { normal, ...after } = facts(pdf);
      assert.notEqual(normal.program, original.program);
      assert.deepEqual(after, originalRetained);
      qpdf.FS.writeFile('/updated.pdf', output);
      assert.deepEqual(qpdf.withDiagnostics(['/updated.pdf', '--check', '--suppress-recovery']), { status: 0, stderr: '' });
    });
  } finally { await engine.destroy(); }
});

test('isolates only the styled widget when other placements share its appearance', async () => {
  const pdf = await syntheticForm('dictionary');
  const form = pdf.getForm();
  const field = form.getTextField('Dispatch code');
  const page = pdf.getPage(1);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.setRotation(degrees(270));
  page.setCropBox(12, 18, 345, 441);
  const shared = widget(field).get(name('AP'));
  for (const y of [160, 220]) field.addToPage(page, { x: 42, y, width: 190, height: 28, font });
  const placements = field.acroField.getWidgets().map(({ dict }) => dict);
  for (const placement of placements) placement.set(name('AP'), shared);
  const reference = (ref) => ({ kind: 'objectNumber', objectNumber: ref.objectNumber });
  const selected = { field: nativeRef(field), widget: { ...reference(pdf.context.getObjectRef(placements[1])), page: reference(page.ref) } };
  const bytes = await save(pdf);
  const original = facts(await load(bytes));
  await assert.rejects(prepareSharedFormWidgetAppearances(bytes, [{ ...selected,
    widget: { ...selected.widget, page: reference(pdf.getPage(0).ref) } }]),
  { name: 'SharedFormAppearanceError', reason: 'invalid-field' });
  const prepared = await prepareSharedFormWidgetAppearances(bytes, [selected]);
  assert.notEqual(prepared, bytes);

  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const doc = await engine.open({ kind: 'bytes', bytes: prepared });
  try {
    await doc.forms.updateWidget(selected.widget, { fontColor: '#145baf', fontSize: 20, strokeWidth: 2 });
    const output = await load(await doc.download({ mode: 'rewrite' }));
    const control = output.getForm().getTextField(field.getName());
    assert.equal(control.getText(), field.getText());
    assert.deepEqual(facts(output), original);
    const appearances = control.acroField.getWidgets().map(({ dict }) => dict.lookup(name('AP')));
    assert.equal(appearances[0], appearances[2]);
    assert.notEqual(appearances[0], appearances[1]);
    assert.notEqual(modeState(appearances[1], 'N').program, original.normal.program);
    for (const mode of ['R', 'D']) assert.deepEqual(modeState(appearances[1], mode), modeState(appearances[0], mode));
  } finally {
    await doc.close();
    await engine.destroy();
  }
});

test('keeps a same-named merged widget editable through its actual page reference', async () => {
  const { pdf, first, second, page } = await mergedSameNameForm();
  const target = { field: nativeRef(first), widget: { ...nativeRef(second), page: nativeRef(page) } };
  const bytes = await save(pdf);
  const prepared = await prepareSharedFormWidgetAppearances(bytes, [target]);
  const result = await load(prepared);
  const firstWidget = widget(result.getForm().getFields().find(({ ref }) => ref === first.ref));
  const secondWidget = result.context.lookup(second.ref);
  const sourceAP = widget(first).get(name('AP'));
  assert.equal(firstWidget.get(name('AP')), sourceAP);
  assert.notEqual(secondWidget.get(name('AP')), sourceAP);
  assert.notEqual(modeState(secondWidget.lookup(name('AP')), 'N').ref, modeState(firstWidget.lookup(name('AP')), 'N').ref);
});

test('preserves encryption, native authority and widget ownership when styling a protected shared appearance', async () => {
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const user = 'widget-fixture-user', owner = 'widget-fixture-owner';
  const { pdf: document } = await mergedSameNameForm();
  document.catalog.set(name('Perms'), document.context.obj({}));
  qpdf.FS.writeFile('/forms.pdf', await save(document));

  function encrypt(restrictions) {
    const result = qpdf.withDiagnostics(['/forms.pdf', '--encrypt', user, owner, '128', '--use-aes=y',
      ...restrictions, '--', '/protected.pdf']);
    assert.deepEqual(result, { status: 0, stderr: '' });
    return qpdf.FS.readFile('/protected.pdf');
  }
  async function readProtected(bytes, check) {
    const doc = await engine.open({ kind: 'bytes', bytes: bytes.slice() }, { password: user });
    try {
      const { fields } = await doc.forms.list();
      const field = fields.find(({ name }) => name === 'Dispatch code');
      const { ref: widget } = field.widgets[1];
      assert.notEqual(widget.objectNumber, field.ref.objectNumber);
      const { pages } = await doc.pages.list();
      return await check(doc, field, { field: field.ref, widget }, pages);
    } finally { await doc.close(); }
  }
  try {
    const encrypted = encrypt([]);
    const audit = qpdfObjectEdits(qpdf, encrypted, { password: user }).readPageAudit();
    assert.equal(audit.encrypt.userpasswordmatched, true);
    const styled = await readProtected(encrypted, async (doc, field, placement, pages) => {
      assert.equal(doc.security.allows('doc.forms.modify'), true);
      assert.throws(() => prepareProtectedFormWidgetAppearances(qpdf, encrypted, user,
        [{ ...placement, widget: { ...placement.widget, page: pages[0].ref } }]), /appearance could not be verified/u);
      const prepared = prepareProtectedFormWidgetAppearances(qpdf, encrypted, user, [placement]);
      assert.notEqual(prepared, encrypted);
      return readProtected(prepared, async (copy, reopened, target) => {
        assert.deepEqual(target, placement);
        assert.equal(reopened.value, field.value);
        await copy.forms.updateWidget(target.widget, { fontColor: '#145baf', fontSize: 20, strokeWidth: 2 });
        return copy.download({ mode: 'rewrite' });
      });
    });
    const saved = qpdfObjectEdits(qpdf, styled, { password: user }).readPageAudit();
    assert.equal(saved.encrypt.userpasswordmatched, true);
    assert.deepEqual(saved.encrypt.capabilities, audit.encrypt.capabilities);
    assert.deepEqual(saved.pages.map(({ object }) => object), audit.pages.map(({ object }) => object));

    const restricted = encrypt(['--modify=form']);
    await readProtected(restricted, async (doc, field, placement) => {
      assert.equal(doc.security.allows('doc.forms.fill'), true);
      assert.equal(doc.security.allows('doc.forms.modify'), false);
      assert.throws(() => prepareProtectedFormWidgetAppearances(qpdf, restricted, user, [placement]), { name: 'NotAllowedError' });
    });
  } finally { await engine.destroy(); }
});

test('allows the AES-256 R6 declaration while preserving existing vendor extensions', async () => {
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  const { pdf } = await mergedSameNameForm();
  const { context } = pdf;
  const vendor = context.register(context.obj({ BaseVersion: '1.7', ExtensionLevel: 1 }));
  pdf.catalog.set(name('Extensions'), context.register(context.obj({
    ADBE: { BaseVersion: '1.7', ExtensionLevel: 8 }, FEFixture: vendor,
  })));
  const user = 'aes-fixture-user';
  qpdf.FS.writeFile('/forms.pdf', await save(pdf));
  const result = qpdf.withDiagnostics(['/forms.pdf', '--encrypt', user, 'aes-fixture-owner', '256', '--', '/protected.pdf']);
  assert.deepEqual(result, { status: 0, stderr: '' });
  const licensed = Buffer.from(qpdf.FS.readFile('/protected.pdf'));
  const source = licensed.toString('latin1');
  // Replace equal-length characters so the synthetic fixture keeps its native object offsets and encryption.
  const declaration = /\/ADBE\s+<<\s+\/BaseVersion\s+\/1\.7\s+\/ExtensionLevel\s+8\s+>>/u;
  assert.match(source, declaration);
  const unannounced = Buffer.from(source.replace(declaration, (text) => ' '.repeat(text.length)), 'latin1');
  const older = Buffer.from(source.replace(declaration, (text) => text.replace(/8(?=\s+>>)/u, '4')), 'latin1');

  function read(bytes) {
    const editor = qpdfObjectEdits(qpdf, bytes, { password: user, strictRead: true });
    const [, records] = editor.read();
    const audit = editor.readPageAudit();
    assert.equal(audit.encrypt.parameters.R, 6);
    const page = audit.pages[0].object;
    const widget = records['obj:' + page].value['/Annots'][0];
    const field = records['obj:' + widget].value['/Parent'];
    const ref = (value) => ({ kind: 'objectNumber', objectNumber: Number(value.split(' ')[0]) });
    const extensions = records['obj:' + records.trailer.value['/Root']].value['/Extensions'];
    const declarations = typeof extensions === 'string' ? records['obj:' + extensions].value : extensions;
    return { records, declarations, firstId: records.trailer.value['/ID'][0],
      encryption: records['obj:' + records.trailer.value['/Encrypt']],
      selected: { field: ref(field), widget: { ...ref(widget), page: ref(page) } },
    };
  }
  for (const candidate of [licensed, unannounced]) {
    const before = read(candidate);
    const prepared = prepareProtectedFormWidgetAppearances(qpdf, candidate, user, [before.selected]);
    assert.notEqual(prepared, candidate);
    const after = read(prepared);
    assert.deepEqual(after.declarations, { ...before.declarations, '/ADBE': { '/BaseVersion': '/1.7', '/ExtensionLevel': 8 } });
    const existingVendor = 'obj:' + before.declarations['/FEFixture'];
    assert.deepEqual(after.records[existingVendor], before.records[existingVendor]);
    assert.equal(after.firstId, before.firstId);
    assert.deepEqual(after.encryption, before.encryption);
    assert.deepEqual(after.selected, before.selected);
  }
  const invalid = read(older);
  assert.equal(invalid.declarations['/ADBE']['/ExtensionLevel'], 4);
  assert.throws(() => prepareProtectedFormWidgetAppearances(qpdf, older, user, [invalid.selected]), /appearance could not be verified/u);
});

test('isolates writable appearance resources used by another field and inherited artwork', async (t) => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const key of ['Resources', 'Font']) await t.test(key, async () => {
      const pdf = await syntheticForm('exclusive');
      const { context } = pdf;
      const form = pdf.getForm();
      const target = form.getTextField('Dispatch code');
      const witness = form.getTextField('Filed copy');
      const courier = await pdf.embedFont(StandardFonts.CourierBold);
      const fonts = context.register(context.obj({ AuthoredFace: courier.ref }));
      const targetResources = context.register(context.obj({ Font: fonts }));
      const originalResources = key === 'Resources' ? targetResources : context.register(context.obj({ Font: fonts }));
      const normal = (value, resources) => context.register(context.flateStream(
        `BT /AuthoredFace 12 Tf 8 8 Td (${value}) Tj ET`, {
          Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 190, 28], Resources: resources,
        }));
      appearanceOf(target).set(name('N'), normal('ORIGINAL70', targetResources));
      const original = normal('ORIGINAL70', originalResources);
      appearanceOf(witness).set(name('N'), original);

      const page = pdf.getPage(2).node;
      page.setXObject(name('ArchivedCopy'), original);
      const inheritedResources = context.register(page.Resources());
      pdf.catalog.Pages().set(name('Resources'), inheritedResources);
      page.delete(name('Resources'));

      const source = await save(pdf);
      const { normal: targetBefore, ...retained } = facts(await load(source));
      assert.notEqual(targetBefore.ref, retained.readOnly.ref);
      const prepared = await prepareSharedFormAppearances(source, [nativeRef(target), nativeRef(form.getDropdown('Route'))],
        undefined, 1024 * 1024);
      assert.notEqual(prepared, source);
      const output = await load(await fill(prepared, engine));
      const { normal: targetAfter, ...after } = facts(output);
      assert.notEqual(targetAfter.program, targetBefore.program);
      assert.deepEqual(after, retained);
      assert.equal(output.getPage(2).node.get(name('Resources')), undefined);
      assert.equal(output.catalog.Pages().get(name('Resources')).toString(), inheritedResources.toString());
    });
  } finally { await engine.destroy(); }
});

test('keeps exclusive unsupported and absent appearances on the existing native route', async () => {
  const pdf = await syntheticForm('exclusive');
  const field = pdf.getForm().getTextField('Dispatch code');
  const ap = appearanceOf(field);
  const resources = ap.lookup(name('N')).dict.lookup(name('Resources'));
  resources.delete(name('Font'));
  const noFont = await save(pdf);
  assert.equal(await prepareSharedFormAppearances(noFont, [nativeRef(field)]), noFont);
  ap.set(name('N'), pdf.context.obj({ Current: ap.get(name('N')) }));
  const refs = [nativeRef(field)];
  const exclusive = await save(pdf);
  assert.equal(await prepareSharedFormAppearances(exclusive, refs), exclusive);
  widget(field).delete(name('AP'));
  const absent = await save(pdf);
  assert.equal(await prepareSharedFormAppearances(absent, refs), absent);
});

test('rejects a broken normal reference, shared unsupported states and preparation budget overflow', async () => {
  const pdf = await syntheticForm('artwork');
  const field = pdf.getForm().getTextField('Dispatch code');
  const refs = [nativeRef(field)];
  const bytes = await save(pdf);
  await assert.rejects(prepareSharedFormAppearances(bytes, refs, undefined, bytes.byteLength + 1),
    { name: 'SharedFormAppearanceError', reason: 'prepared-too-large' });
  const ap = appearanceOf(field);
  ap.set(name('N'), pdf.context.obj({ Current: ap.get(name('N')) }));
  await assert.rejects(prepareSharedFormAppearances(await save(pdf), refs),
    { name: 'SharedFormAppearanceError', reason: 'unsupported-shared-appearance' });
  ap.set(name('N'), PDFRef.of(100, 0));
  await assert.rejects(prepareSharedFormAppearances(await save(pdf), refs),
    { name: 'SharedFormAppearanceError', reason: 'invalid-appearance' });
});

test('refuses ambiguous shared widget ownership before altering the source bytes', async () => {
  const pdf = await syntheticForm('dictionary');
  const field = pdf.getForm().getTextField('Dispatch code');
  const duplicated = pdf.context.getObjectRef(widget(field));
  pdf.getPage(2).node.addAnnot(duplicated);
  const bytes = await save(pdf);
  const originalSha = digest(bytes);
  await assert.rejects(prepareSharedFormAppearances(bytes, [nativeRef(field)]),
    { name: 'SharedFormAppearanceError', reason: 'invalid-field' });
  assert.equal(digest(bytes), originalSha);
});
