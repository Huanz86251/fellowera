import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDict, PDFDocument, PDFHexString, PDFName, decodePDFRawStream } from 'pdf-lib';
import { contentOperations } from '../src/pdf/layer-content.js';
import { repairFilledTextAlignment } from '../src/pdf/edit/form-text-alignment.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { writeRotationRevision } from '../src/pdf/edit/rotation-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { saveRewritablePdf } from '../src/pdf/rewritable-pdf.js';
import { staleFormAppearancePdf } from './pdf-fixed-form-appearance-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const signal = new AbortController().signal;
const fieldName = 'Dispatch code';

function appearance(pdf, field) {
  const model = pdf.getForm().getTextField(field).acroField;
  const stream = pdf.context.lookup(model.getWidgets()[0].getNormalAppearance());
  return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
}

function xPosition(content) {
  const move = [...contentOperations(content)].find(({ value }) => value === 'Td');
  return Number(move?.operands[0]?.value);
}

async function withFill(options, callback) {
  const { alignment = 'document', stream = false, revision = false, documentAlignment = 2, borderWidth, explicitAlignment, dash } = options;
  const source = await open(await staleFormAppearancePdf({ pending: false, alignment }));
  const form = source.getForm();
  form.acroForm.dict.set(name('Q'), source.context.obj(documentAlignment));
  if (borderWidth !== undefined || explicitAlignment !== undefined) {
    const field = form.getTextField(fieldName);
    if (borderWidth !== undefined) {
      const border = field.acroField.getWidgets()[0].getOrCreateBorderStyle();
      border.setWidth(borderWidth);
      if (dash !== undefined) {
        border.dict.set(name('S'), name('D'));
        if (dash) border.dict.set(name('D'), source.context.obj(dash));
      }
    }
    if (explicitAlignment !== undefined) field.setAlignment(explicitAlignment);
  }
  let bytes = await source.save({ useObjectStreams: stream, updateFieldAppearances: false });
  if (revision) {
    const qpdf = await openQpdf(wasm);
    const updated = await writeRotationRevision(qpdf, bytes, source.getPages().map(({ ref }, index) =>
      ({ number: ref.objectNumber, rotation: index ? 90 : 0 })));
    assert.deepEqual(updated.subarray(0, bytes.length), bytes);
    bytes = updated;
  }
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const { fields } = await doc.forms.list();
      const current = fields.find(({ name }) => name.endsWith(fieldName));
      const change = await doc.apply({ ops: [{ type: 'forms.setValue', field: current.ref, value: { value: 'EXPECTED-731' } }] });
      const [{ field, widgets }] = change.items;
      const output = await doc.download({ mode: 'rewrite' });
      await callback({ bytes, doc, change, field, widgets, output, edited: await open(output) });
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
}

test('retains right-aligned native text, sibling widget appearance and original source after saving a prior revision', async () => {
  const qpdf = await openQpdf(wasm);
  for (const stream of [false, true]) await withFill({ revision: true, stream }, async ({ bytes, doc, change, edited, field, widgets }) => {
    assert.equal(widgets[0].textAlign, 'right');
    const before = appearance(edited, fieldName);
    const sibling = appearance(edited, 'Retained ID');
    assert.equal(xPosition(before), 0);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), true);
    const saved = await saveRewritablePdf(edited);
    checkRevisionStructure(qpdf, saved);
    const result = await open(saved);
    assert.ok(Math.abs(xPosition(appearance(result, fieldName)) - 147.308) < .001);
    assert.equal(appearance(result, 'Retained ID'), sibling);
    assert.equal(result.getForm().getTextField(fieldName).getText(), 'EXPECTED-731');
    assert.equal(result.getForm().getTextField(fieldName).acroField.dict.has(name('Q')), false);
    assert.equal(String(result.getForm().acroForm.dict.get(name('Q'))), '2');
    assert.equal(result.getPage(1).getRotation().angle, 90);
    assert.ok(result.getPage(0).node.Annots().asArray().some((ref) =>
      result.context.lookup(ref, PDFDict).lookup(name('A'))?.lookup?.(name('URI'))?.decodeText?.() === 'https://example.invalid/form-audit'));
    const reopened = await open(bytes);
    assert.equal(reopened.getForm().getTextField(fieldName).getText(), 'APPROVED-042');
    await doc.apply({ undoOf: change.meta.opId });
    const undo = (await doc.forms.list()).fields.find(({ name }) => name === fieldName);
    assert.equal(undo.value, 'APPROVED-042');
  });
});

test('centers short verified lines when the inherited document default is centered', () =>
  withFill({ documentAlignment: 1 }, ({ edited, field }) => {
    assert.equal(xPosition(appearance(edited, fieldName)), 0);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), true);
    assert.ok(Math.abs(xPosition(appearance(edited, fieldName)) - 73.654) < .001);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
  }));

test('keeps explicit field and inherited parent alignment unchanged', async () => {
  for (const alignment of ['field', 'parent']) await withFill({ alignment }, ({ edited, field }) => {
    const prior = appearance(edited, field.name);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, field.name), prior);
  });
});

test('keeps fields that lack provenance, exact cached text, or a simple normal appearance unchanged', () =>
  withFill({}, ({ edited, field }) => {
    const before = appearance(edited, fieldName);
    const model = edited.getForm().getTextField(fieldName).acroField;
    assert.equal(repairFilledTextAlignment(edited, [{ ...field, name: 'An unrelated control' }], signal), false);
    const priorValue = model.dict.get(name('V'));
    model.dict.set(name('V'), PDFHexString.fromText('Different cached value'));
    assert.equal(repairFilledTextAlignment(edited, [{ ...field, value: 'Different cached value' }], signal), false);
    model.dict.set(name('V'), priorValue);
    const widget = model.getWidgets()[0].dict;
    const ap = widget.lookup(name('AP'), PDFDict);
    ap.set(name('R'), ap.get(name('N')));
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, fieldName), before);
  }));

function appearanceWithoutHorizontalOrigin(program) {
  const x = [...contentOperations(program)].find(({ value }) => value === 'Td').operands[0];
  return (program.slice(0, x.at) + ' x ' + program.slice(x.end)).replace(/\s+x\s+/u, ' x ');
}

test('matches native center and right alignment for one solid rectangular border', async () => {
  for (const [documentAlignment, borderWidth] of [[1, .8], [2, 1.6]]) {
    let expected;
    const options = { documentAlignment, borderWidth };
    await withFill({ ...options, explicitAlignment: documentAlignment }, ({ edited, field }) => {
      const program = appearance(edited, fieldName);
      expected = xPosition(program);
      assert.ok(expected > 55);
      assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    });
    await withFill(options, async ({ edited, field }) => {
      const original = appearance(edited, fieldName);
      const sibling = appearance(edited, 'Retained ID');
      assert.ok(Math.abs(xPosition(original) - borderWidth * 2) < .0001);
      assert.equal(repairFilledTextAlignment(edited, [field], signal), true);
      const repaired = await open(await saveRewritablePdf(edited));
      const program = appearance(repaired, fieldName);
      assert.ok(Math.abs(xPosition(program) - expected) < .001);
      assert.equal(appearanceWithoutHorizontalOrigin(program), appearanceWithoutHorizontalOrigin(original));
      assert.equal(appearance(repaired, 'Retained ID'), sibling);
      assert.equal(repairFilledTextAlignment(repaired, [field], signal), false);
    });
  }
});

function replaceAppearanceProgram(pdf, widget, program) {
  const normal = widget.lookup(name('AP'), PDFDict).get(name('N'));
  const stream = pdf.context.lookup(normal);
  const changed = pdf.context.flateStream(program);
  for (const [key, value] of stream.dict.entries()) {
    if (!['/Length', '/Filter', '/DecodeParms'].includes(key.asString())) changed.dict.set(key, value);
  }
  pdf.context.assign(normal, changed);
}

test('matches the native text origin for explicit rectangular dash patterns without redrawing the border', async () => {
  const qpdf = await openQpdf(wasm);
  for (const [documentAlignment, borderWidth, dash] of [[1, .8, [3, 2]], [2, 1.6, [5, 1.5]]]) {
    let nativeX;
    const options = { documentAlignment, borderWidth, dash };
    await withFill({ ...options, explicitAlignment: documentAlignment }, ({ edited }) => {
      nativeX = xPosition(appearance(edited, fieldName));
      assert.ok(nativeX > 55);
    });
    await withFill(options, async ({ edited, field }) => {
      const original = appearance(edited, fieldName);
      const sibling = appearance(edited, 'Retained ID');
      const setting = [...contentOperations(original)].find(({ value }) => value === 'd');
      assert.deepEqual(setting.operands.map(({ value }) => value), ['[', ...dash.map(String), ']', '0']);
      assert.ok(Math.abs(xPosition(original) - 2 * borderWidth) < .0001);
      assert.equal(repairFilledTextAlignment(edited, [field], signal), true);
      const saved = await saveRewritablePdf(edited);
      checkRevisionStructure(qpdf, saved);
      const reopened = await open(saved);
      const program = appearance(reopened, fieldName);
      assert.ok(Math.abs(xPosition(program) - nativeX) < .001);
      assert.equal(appearanceWithoutHorizontalOrigin(program), appearanceWithoutHorizontalOrigin(original));
      assert.equal(appearance(reopened, 'Retained ID'), sibling);
      assert.equal(repairFilledTextAlignment(reopened, [field], signal), false);
    });
  }
});

test('keeps dashed appearances with implicit patterns, mismatched dash settings or different paths unchanged', async () => {
  await withFill({ borderWidth: .8, dash: null }, ({ edited, field }) => {
    const original = appearance(edited, fieldName);
    assert.match(original, /\[3 \] 0 d/u);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, fieldName), original);
  });
  await withFill({ borderWidth: .8, dash: [3, 2] }, ({ edited, field }) => {
    const original = appearance(edited, fieldName);
    const widget = edited.getForm().getTextField(fieldName).acroField.getWidgets()[0].dict;
    const border = widget.lookup(name('BS'), PDFDict);
    const pattern = border.get(name('D'));
    border.set(name('D'), edited.context.obj([3, 6]));
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, fieldName), original);
    border.set(name('D'), pattern);
    const operations = [...contentOperations(original)];
    const phase = operations.find(({ value }) => value === 'd').operands.at(-1);
    const corner = operations.find(({ value }) => value === 'l').operands[1];
    for (const [token, value] of [[phase, '1'], [corner, '5']]) {
      const custom = original.slice(0, token.at) + value + original.slice(token.end);
      replaceAppearanceProgram(edited, widget, custom);
      assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
      assert.equal(appearance(edited, fieldName), custom);
    }
  });
});

test('retains explicit left, rich text, dashed or differently clipped bordered appearances', async () => {
  await withFill({ borderWidth: .8, explicitAlignment: 0 }, ({ edited, field }) => {
    const original = appearance(edited, fieldName);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, fieldName), original);
  });
  await withFill({ borderWidth: .8 }, ({ edited, field }) => {
    const original = appearance(edited, fieldName);
    const model = edited.getForm().getTextField(fieldName).acroField;
    const widget = model.getWidgets()[0].dict;
    const border = widget.lookup(name('BS'), PDFDict);
    model.dict.set(name('RV'), PDFHexString.fromText('<body><p>Authored rich text</p></body>'));
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    model.dict.delete(name('RV'));
    border.set(name('S'), name('D'));
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    border.delete(name('S'));
    border.set(name('W'), edited.context.obj(1));
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    border.set(name('W'), edited.context.obj(.8));
    assert.equal(appearance(edited, fieldName), original);

    const at = [...contentOperations(original)].find(({ value }) => value === 'BMC').end;
    const re = [...contentOperations(original)].find(({ value, start }) => value === 're' && start > at);
    const left = re.operands[0];
    const program = original.slice(0, left.at) + '1.3' + original.slice(left.end);
    replaceAppearanceProgram(edited, widget, program);
    assert.equal(repairFilledTextAlignment(edited, [field], signal), false);
    assert.equal(appearance(edited, fieldName), program);
  });
});
