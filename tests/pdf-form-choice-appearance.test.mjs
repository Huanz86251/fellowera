import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFHexString, PDFName, PDFNull, PDFRef, StandardFonts } from 'pdf-lib';
import { contentOperations } from '../src/pdf/content-stream.js';
import { formValueDraft } from '../src/pdf/edit/form-values.js';
import { embedPdfSubset } from '../src/pdf/font.js';
import { resetFormPdf } from './pdf-fixture.mjs';

const assetUrls = registerHooks({
  resolve(specifier, context, next) {
    if (/(?:\?|&)url(?:&|$)/u.test(specifier)) return { url: 'data:text/javascript,export default undefined', shortCircuit: true };
    return next(specifier, context);
  },
});
const { repairFormChoiceLabels } = await import('../src/pdf/edit/form-choice-appearance.js');
const { createFormValueWriter } = await import('../src/pdf/edit/session.js');
assetUrls.deregister();

const name = PDFName.of;
const quadding = name('Q');
const fieldName = 'dispatch.window';
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const save = (pdf) => pdf.save({ useObjectStreams: false, updateFieldAppearances: false });

async function withNativeChoice(style, action) {
  const input = await open(await resetFormPdf());
  const form = input.getForm();
  const model = form.getDropdown(fieldName).acroField;
  const owners = { widget: model.getWidgets()[0].dict, field: model.dict,
    parent: model.dict.lookup(name('Parent')), document: form.acroForm.dict };
  for (const [where, value] of Object.entries(style)) owners[where].set(quadding, input.context.obj(value));
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const native = await engine.open({ kind: 'bytes', bytes: await save(input) });
    try {
      const original = (await native.forms.list()).fields.find(({ name }) => name === fieldName);
      await native.apply({ ops: [{ type: 'forms.setValue', field: original.ref, value: { value: 'AM' } }] });
      const field = (await native.forms.list()).fields.find(({ name }) => name === fieldName);
      await action(await native.download({ mode: 'rewrite' }), field);
    } finally { await native.close(); }
  } finally { await engine.destroy(); }
}

async function choicePositions(bytes, field) {
  const pdf = await open(await repairFormChoiceLabels(bytes, [field]));
  const model = pdf.getForm().getDropdown(fieldName).acroField;
  assert.equal(model.dict.lookup(name('V')).decodeText(), 'AM');
  assert.equal(pdf.getForm().getTextField('request.ticket').getText(), '00981');
  assert.equal(pdf.getPage(1).getRotation().angle, 90);
  return model.getWidgets().map(({ dict }) => textPosition(dict));
}

function textPosition(widget) {
  const stream = widget.lookup(name('AP')).lookup(name('N'));
  const text = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
  assert.match(text, /<4561726C79207368696674>\s*Tj/iu);
  const positions = [...contentOperations(text)].filter(({ value }) => value === 'Tm');
  assert.equal(positions.length, 1);
  return positions[0].operands.slice(-2).map(({ value }) => Number(value));
}

test('keeps parent and document choice quadding on both linked widgets, including the rotated crop', async () => {
  const placements = new Map();
  for (const [mode, style] of [
    ['left', { field: 0 }], ['center', { field: 1 }], ['right', { field: 2 }],
    ['parent', { parent: 2, document: 1 }], ['document', { document: 2 }],
    ['parent left', { parent: 0, document: 2 }],
    ['widget left', { widget: 0, parent: 2, document: 1 }],
  ]) {
    await withNativeChoice(style, async (native, field) => placements.set(mode, await choicePositions(native, field)));
  }
  const left = placements.get('left'), center = placements.get('center'), right = placements.get('right');
  assert.equal(right.length, 2);
  assert.ok(right.every(([x], index) => x - left[index][0] > 30));
  assert.ok(center.every(([x], index) => left[index][0] < x && x < right[index][0]));
  assert.deepEqual(placements.get('parent'), right);
  assert.deepEqual(placements.get('document'), right);
  assert.deepEqual(placements.get('parent left'), left);
  assert.deepEqual(placements.get('widget left'), [left[0], right[1]]);
});

test('uses left choice quadding when an inherited value or parent chain is unverified', async () => {
  let left;
  await withNativeChoice({ field: 0 }, async (bytes, field) => { left = await choicePositions(bytes, field); });
  await withNativeChoice({ document: 2 }, async (native, field) => {
    for (const value of [name('WrongType'), -1, 3, 1.5]) {
      const pdf = await open(native);
      const model = pdf.getForm().getDropdown(fieldName).acroField;
      model.dict.lookup(name('Parent')).set(quadding, pdf.context.obj(value));
      assert.deepEqual(await choicePositions(await save(pdf), field), left);
    }
    for (const kind of ['detached', 'wrong type', 'cycle', 'excess ancestors']) {
      const pdf = await open(native);
      const form = pdf.getForm().acroForm.dict;
      const model = pdf.getForm().getDropdown(fieldName).acroField;
      const parentRef = model.dict.get(name('Parent'));
      const parent = model.dict.lookup(name('Parent'));
      parent.set(quadding, pdf.context.obj(2));
      const roots = form.lookup(name('Fields'), PDFArray);
      const at = roots.asArray().indexOf(parentRef);
      assert.ok(at >= 0);
      if (kind === 'detached') roots.remove(at);
      if (kind === 'wrong type') parent.set(name('Parent'), name('WrongType'));
      if (kind === 'cycle') {
        parent.set(name('Parent'), parentRef);
        parent.lookup(name('Kids'), PDFArray).push(parentRef);
      }
      if (kind === 'excess ancestors') {
        let childRef = parentRef;
        for (let depth = 0; depth < 64; depth++) {
          const ancestor = pdf.context.obj({ T: 'Synthetic field group ' + depth, Kids: [childRef] });
          const ref = pdf.context.register(ancestor);
          pdf.context.lookup(childRef).set(name('Parent'), ref);
          childRef = ref;
        }
        roots.set(at, childRef);
      }
      const changed = await repairFormChoiceLabels(await save(pdf), [field]);
      const output = await open(changed);
      // Locate the known widgets without rediscovering the intentionally invalid field tree.
      const positions = field.widgets.map(({ ref }) =>
        textPosition(output.context.lookup(PDFRef.of(ref.objectNumber, ref.generation ?? 0))));
      assert.deepEqual(positions, left, kind);
    }
  });
});

test('treats direct and indirect null declarations as absent without weakening ancestor ownership', async () => {
  let right;
  await withNativeChoice({ field: 2 }, async (bytes, field) => {
    right = await choicePositions(bytes, field);
    for (const indirect of [false, true]) {
      const pdf = await open(bytes);
      const widget = pdf.getForm().getDropdown(fieldName).acroField.getWidgets()[0].dict;
      widget.set(quadding, indirect ? pdf.context.register(PDFNull) : PDFNull);
      assert.deepEqual(await choicePositions(await save(pdf), field), right);
    }
  });
  await withNativeChoice({ document: 2 }, async (bytes, field) => {
    for (const indirect of [false, true]) {
      const pdf = await open(bytes);
      const model = pdf.getForm().getDropdown(fieldName).acroField.dict;
      const owner = model.lookup(name('Parent'));
      const absent = indirect ? pdf.context.register(PDFNull) : PDFNull;
      model.set(quadding, absent);
      owner.set(quadding, absent);
      owner.set(name('Parent'), absent);
      const output = await open(await repairFormChoiceLabels(await save(pdf), [field]));
      // Resolve by the native references because PDF-lib's qualified-name helper expects dictionary parents.
      const positions = field.widgets.map(({ ref }) =>
        textPosition(output.context.lookup(PDFRef.of(ref.objectNumber, ref.generation ?? 0))));
      assert.deepEqual(positions, right);
    }
  });
});

test('keeps unselected list labels painted when filling and resetting a Latin choice', async (t) => {
  const signal = new AbortController().signal;
  const fontBytes = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  const pdf = await PDFDocument.create();
  const cjk = await embedPdfSubset(pdf, fontBytes, signal);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.getForm();
  const variants = [
    ['Latin list', ['ALPHA', 'BRAVO'], helvetica],
    ['Mixed list', ['ALPHA', '東京点検', 'BRAVO'], cjk],
  ];
  for (const [field, labels, font] of variants) {
    const list = form.createOptionList(field);
    list.setOptions(labels);
    list.select(labels.at(-1));
    list.addToPage(pdf.addPage([300, 300]), { x: 25, y: 100, width: 220, height: 100, font });
    const { acroField } = list;
    const options = labels.map((label, index) => ({ value: PDFHexString.fromText('key-' + index), display: PDFHexString.fromText(label) }));
    acroField.setOptions(options);
    acroField.setValues([options.at(-1).value]);
    acroField.dict.set(name('DV'), options.at(-1).value);
    acroField.setDefaultAppearance('/Helv 14 Tf 0 g');
    acroField.getWidgets()[0].setDefaultAppearance('/Helv 14 Tf 0 g');
  }
  form.acroForm.dict.set(name('DR'), pdf.context.obj({ Font: { Helv: helvetica.ref } }));

  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), 'https://local-font.test.invalid/engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    requests++;
    return new Response(fontBytes);
  });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  t.after(() => engine.destroy());
  let doc = await engine.open({ kind: 'bytes', bytes: await save(pdf) });
  const writer = createFormValueWriter(engine, signal);
  const lookup = async (field) => (await doc.forms.list()).fields.find(({ name: fieldName }) => fieldName === field);
  const draft = async (field, index) => formValueDraft(await lookup(field), ['key-' + index]);
  const fill = (entry) => writer.setValues(doc, [entry]);
  try {
    await fill(await draft('Latin list', 0));
    assert.equal(requests, 0);
    const mixed = await draft('Mixed list', 0);
    assert.equal(mixed.appearance, 'ALPHA');
    const changes = [
      [() => fill(mixed), 0],
      [async () => writer.resetValues(doc, [await draft('Mixed list', 2)]), 2],
    ];
    for (const [change, index] of changes) {
      const result = await change();
      assert.deepEqual(result.meta?.missingCharacters ?? [], []);
      assert.equal(requests, 1);
      const bytes = await doc.download({ mode: 'rewrite' });
      const saved = await open(bytes);
      const list = saved.getForm().getOptionList('Mixed list').acroField;
      assert.deepEqual(list.getValues().map((value) => value.decodeText()), ['key-' + index]);
      assert.deepEqual(list.dict.lookup(name('I')).asArray().map((value) => value.asNumber()), [index]);
      assert.deepEqual(list.getOptions().map(({ display }) => display.decodeText()), variants[1][1]);
      const stream = list.getWidgets()[0].dict.lookup(name('AP')).lookup(name('N'));
      const fonts = stream.dict.lookup(name('Resources')).lookup(name('Font'));
      const [local, ref] = fonts.entries().find(([, font]) =>
        String(saved.context.lookup(font).lookup(name('BaseFont'))).includes('NotoSansCJKsc'));
      const cmap = decodePDFRawStream(saved.context.lookup(ref).lookup(name('ToUnicode'))).decode();
      const mapping = new Map([...new TextDecoder().decode(cmap).matchAll(/^<([\da-f]{4})> <([\da-f]{4})>$/gimu)]
        .map(([, glyph, unicode]) => [glyph.toUpperCase(), String.fromCharCode(parseInt(unicode, 16))]));
      const source = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      // Contiguous subset CIDs use an array bfrange instead of individual bfchar entries.
      for (const [, start, end, array] of new TextDecoder().decode(cmap).matchAll(/^<([\da-f]{4})> <([\da-f]{4})> \[([^\]]+)\]$/gimu)) {
        const values = [...array.matchAll(/<([\da-f]{4})>/giu)];
        assert.equal(values.length, parseInt(end, 16) - parseInt(start, 16) + 1);
        for (const [i, [, value]] of values.entries()) {
          mapping.set((parseInt(start, 16) + i).toString(16).toUpperCase().padStart(4, '0'), String.fromCharCode(parseInt(value, 16)));
        }
      }
      let font, label = '';
      for (const { value, operands } of contentOperations(source)) {
        if (value === 'Tf') font = operands[0].value;
        if (value === 'Tj' && font === local.toString()) {
          const { at, end } = operands[0];
          const operand = source.slice(at, end);
          assert.match(operand, /^<(?:[\da-f]{4})+>$/iu);
          label += operand.slice(1, -1).match(/.{4}/gu).map((glyph) => mapping.get(glyph.toUpperCase())).join('');
        }
      }
      assert.equal(label, '東京点検');
      assert.deepEqual(saved.getForm().getOptionList('Latin list').getSelected(), ['key-0']);
      if (index === 0) {
        const previous = doc;
        doc = await engine.open({ kind: 'bytes', bytes });
        await previous.close();
      }
    }
  } finally { await doc.close(); }
});

test('writes Ukrainian and extended Latin form answers without loading CJK for those scripts', async (t) => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 600]);
  const field = pdf.getForm().createTextField('Applicant');
  field.addToPage(page, { x: 32, y: 468, width: 306, height: 28 });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const file = new URL(url).pathname.split('/').pop();
    assert.ok(['NotoSans-Regular.ttf', 'NotoSansCJKsc-Regular.otf'].includes(file));
    requests.push(file);
    return new Response(await readFile('public/engines/pdf-edit/' + file));
  });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  t.after(() => engine.destroy());
  const doc = await engine.open({ kind: 'bytes', bytes: await save(pdf) });
  const writer = createFormValueWriter(engine, new AbortController().signal);
  try {
    const fill = async (value) => {
      const { fields } = await doc.forms.list();
      const result = await writer.setValues(doc, [formValueDraft(fields[0], value)]);
      assert.deepEqual(result.meta?.missingCharacters ?? [], []);
      const copy = await open(await doc.download({ mode: 'rewrite' }));
      const saved = copy.getForm().getTextField('Applicant');
      assert.equal(saved.getText(), value);
      const stream = saved.acroField.getWidgets()[0].dict.lookup(name('AP')).lookup(name('N'));
      const fonts = stream.dict.lookup(name('Resources')).lookup(name('Font'));
      return fonts.entries().map(([, ref]) => String(copy.context.lookup(ref).lookup(name('BaseFont')))).join(' ');
    };
    await fill('Jane Patel');
    await fill('Café');
    assert.deepEqual(requests, []);
    await fill('Cafe\u0301');
    assert.deepEqual(requests, ['NotoSans-Regular.ttf']);
    const ukrainian = await fill('Ірина Коваль');
    assert.match(ukrainian, /NotoSans-Regular/u);
    assert.doesNotMatch(ukrainian, /LastResort/u);
    await fill('Євгенія Їжак Ґанна');
    assert.deepEqual(requests, ['NotoSans-Regular.ttf']);
    const latin = await fill('Łukasz D’Arcy');
    assert.match(latin, /NotoSans-Regular/u);
    assert.doesNotMatch(latin, /LastResort/u);
    await fill('Łódź');
    assert.deepEqual(requests, ['NotoSans-Regular.ttf']);
    const list = formValueDraft({ kind: 'listbox', options: [{ label: 'Łódź' }, { label: '東京' }] }, []);
    assert.equal(list.fallbackSample, 'Łódź東京');
    const mixed = await fill('Ірина Łukasz 林');
    assert.match(mixed, /NotoSans-Regular/u);
    assert.match(mixed, /NotoSansCJKsc/u);
    assert.doesNotMatch(mixed, /LastResort/u);
    assert.deepEqual(requests, ['NotoSans-Regular.ttf', 'NotoSansCJKsc-Regular.otf']);
  } finally { await doc.close(); }
});

test('rejects unsupported characters before any field changes and shares identical multilingual appearance subsets', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile('public' + url.pathname)));
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  t.after(() => engine.destroy());
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  for (const [i, label] of ['Name', 'Comments', 'Other'].entries()) {
    pdf.getForm().createTextField(label).addToPage(page, { x: 20, y: 200 + i * 40, width: 420, height: 32 });
  }
  const writer = createFormValueWriter(engine, new AbortController().signal);
  const doc = await engine.open({ kind: 'bytes', bytes: await save(pdf) });
  try {
    const { fields } = await doc.forms.list();
    const entries = (values) => values.map((value, index) => formValueDraft(fields[index], value));
    await assert.rejects(writer.setValues(doc, entries(['John', 'Bad \u{10ffff}'])), (error) =>
      error.issue === 'glyphs' && error.field === 'Comments' && error.detail === '\u{10ffff}');
    assert.ok((await doc.forms.list()).fields.every(({ value }) => !value));
    const values = ['Łukasz İşık 中文 דוד', '中文 الإيرادات لا', '東京 राजस्व क्ष'];
    const result = await writer.setValues(doc, entries(values));
    assert.deepEqual(result.meta?.missingCharacters ?? [], []);
    const bytes = await doc.download({ mode: 'rewrite' });
    const saved = await open(await repairFormChoiceLabels(bytes, [], { sharedFields: fields }));
    const cjk = fields.map((field, i) => {
      const input = saved.getForm().getTextField(field.name);
      assert.equal(input.getText(), values[i]);
      const fonts = input.acroField.getWidgets()[0].dict.lookup(name('AP')).lookup(name('N')).dict.lookup(name('Resources')).lookup(name('Font'));
      const names = fonts.values().map((ref) => saved.context.lookup(ref).lookup(name('BaseFont')).decodeText());
      assert.doesNotMatch(names.join(' '), /LastResort/u);
      assert.match(names.join(' '), [/Hebrew/u, /Arabic/u, /Devanagari/u][i]);
      return fonts.values()[names.findIndex((face) => face.includes('NotoSansCJK'))];
    });
    assert.ok(cjk.every((ref) => ref instanceof PDFRef));
    assert.equal(cjk[0], cjk[1]);
    assert.notEqual(cjk[0], cjk[2]);
  } finally { await doc.close(); }
});
