import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { confirmedFormRemovalOps, formsTargetingDeletedPages, mayRemovePageFormPlacements } from '../src/pdf/edit/form-page-removal.js';
import { nativeResponseData } from '../src/pdf/form-responses.js';
import { linkGeometryTask } from '../src/pdf/link-geometry.js';
import { linksTargetingDeletedPages } from '../src/pdf/pdf-links.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { editorToolPermissions } from '../src/pdf/tool-catalog.js';
import { nestedPageDeletionFormPdf, pageDeletionFormPdf } from './pdf-form-page-removal-fixture.mjs';

const key = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const save = (pdf) => pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
const engineForTest = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const inspect = (file, fields, candidates) => linkGeometryTask('inspect-page-deletion', { file, fields, candidates });
const blob = (bytes) => new Blob([bytes], { type: 'application/pdf' });

async function nativeFacts(document) {
  const { fields } = await document.forms.list();
  const { pages } = await document.pages.list();
  const offered = nativeResponseData(fields, { maxText: 4_000 }).values;
  return { pages: pages.map(({ ref }) => ref.objectNumber),
    fields: fields.map(({ ref, name, widgets, value }) => [name, { ref, value, widgets }]),
    responses: [...offered].map(([name, { content }]) => [name, content]).sort(([a], [b]) => a.localeCompare(b)) };
}

async function pdfFacts(bytes) {
  const pdf = await load(bytes);
  const form = pdf.getForm();
  const pages = pdf.getPages();
  const widgets = new Map(pages.flatMap(({ ref, node }) => (node.Annots()?.asArray() ?? []).map((item) => [pdf.context.lookup(item), String(ref)])));
  const fields = Object.fromEntries(form.getFields().map((field) => {
    const { ref, dict } = field.acroField;
    const placements = field.acroField.getWidgets().map(({ dict: widget }) => {
      const normal = widget.lookup(key('AP'))?.lookup(key('N'));
      return { page: widgets.get(widget) ?? null, appearance: normal ? Buffer.from(decodePDFRawStream(normal).decode()).toString('base64') : null };
    });
    return [field.getName(), { ref: String(ref), value: field.getText(), merged: dict.has(key('Subtype')), placements }];
  }));
  const pageObjects = pages.map(({ ref, node }) => {
    const annotations = node.get(key('Annots'));
    const contents = node.lookup(key('Contents'));
    const streams = contents instanceof PDFArray ? contents.asArray().map((item) => pdf.context.lookup(item)) : [contents];
    const notes = (node.Annots()?.asArray() ?? []).flatMap((item) => {
      const annotation = pdf.context.lookup(item);
      return annotation.lookup(key('Subtype')) === key('Text') ? [[String(item), annotation.lookup(key('Contents')).decodeText()]] : [];
    });
    return { ref: ref.objectNumber, annotations: annotations instanceof PDFRef ? String(annotations) : null, notes,
      content: streams.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('base64')) };
  });
  return { fields, pageObjects };
}

for (const [label, merged, indirectPages] of [
  ['separate fields and direct arrays', false, []], ['a merged field and direct arrays', true, []],
  ['separate fields and indirect arrays on the removed and kept pages', false, [1, 2]],
  ['a merged field and an indirect array on the kept page', true, [2]],
]) {
  test(`removes confirmed placements with ${label} and restores them with one undo`, async () => {
    const source = await pageDeletionFormPdf(merged, { indirectPages });
    const original = source.slice();
    const engine = engineForTest();
    const document = await engine.open({ kind: 'bytes', bytes: source });
    try {
      assert.equal(mayRemovePageFormPlacements(document, true), true);
      const { pages: [a, b, c] } = await document.pages.list();
      await document.pages.reorder([b.ref], { before: a.ref });
      const before = await nativeFacts(document);
      const currentBytes = await document.download({ mode: 'rewrite' });
      const { fields: rawBefore, pageObjects } = await pdfFacts(currentBytes);
      assert.deepEqual(pageObjects.filter(({ annotations }) => annotations).map(({ ref }) => ref),
        indirectPages.map((index) => [a, b, c][index].ref.objectNumber));
      assert.equal(rawBefore.removed.merged, merged);
      const fields = formsTargetingDeletedPages(await document.forms.list(), [b.ref]);
      const links = linksTargetingDeletedPages((await document.annotations.list()).annotations, [b.ref]);
      const current = blob(currentBytes);
      let reads = 0;
      const { keys, fieldIds } = await inspect({ size: current.size, arrayBuffer() { reads++; return current.arrayBuffer(); } }, fields, links);
      assert.equal(reads, 1);
      assert.equal(keys.length, 1);
      assert.deepEqual(fieldIds, fields.map(({ field }) => field.objectNumber));
      const edits = confirmedFormRemovalOps(fields, fieldIds);
      assert.deepEqual(edits.map(({ type }) => type), ['forms.delete', 'forms.deleteWidget', 'forms.deleteWidget']);
      const link = links.find(({ key }) => key === keys[0]);
      const deletion = await document.apply({ ops: [{ type: 'annotations.update', ref: link.ref,
        expect: { target: link.expectedTarget }, patch: { target: null } }, ...edits, { type: 'pages.delete', pages: [b.ref] }] });
      const bytes = await document.download({ mode: 'rewrite' });
      const qpdf = await openQpdf(wasm);
      assert.equal(qpdfObjectEdits(qpdf, bytes).passesStrictCheck(), true);
      const reopened = await engine.open({ kind: 'bytes', bytes });
      try {
        const after = await nativeFacts(reopened);
        assert.deepEqual(after, await nativeFacts(document));
        assert.deepEqual(after.pages, [a.ref.objectNumber, c.ref.objectNumber]);
        assert.deepEqual(after.responses, [['kept', 'Alpha'], ['shared', '00303']]);
        assert.deepEqual(after.fields.find(([name]) => name === 'unplaced'), before.fields.find(([name]) => name === 'unplaced'));
        assert.deepEqual(linksTargetingDeletedPages((await reopened.annotations.list()).annotations, [b.ref]), []);
      } finally { await reopened.close(); }
      const { fields: rawAfter, pageObjects: retainedPages } = await pdfFacts(bytes);
      assert.deepEqual(retainedPages, pageObjects.filter(({ ref }) => ref !== b.ref.objectNumber));
      assert.deepEqual(rawAfter, { kept: rawBefore.kept, unplaced: rawBefore.unplaced,
        shared: { ...rawBefore.shared, placements: [rawBefore.shared.placements[1]] } });
      await document.apply({ undoOf: deletion.meta.opId });
      assert.deepEqual(await nativeFacts(document), before);
      assert.deepEqual(await pdfFacts(await document.download({ mode: 'rewrite' })), { fields: rawBefore, pageObjects });
      const both = formsTargetingDeletedPages(await document.forms.list(), [b.ref, c.ref]);
      const verified = await inspect(blob(await document.download({ mode: 'rewrite' })), both);
      assert.deepEqual(confirmedFormRemovalOps(both, verified.fieldIds).map(({ type }) => type), ['forms.delete', 'forms.delete']);
      assert.deepEqual(source, original);
    } finally { await document.close(); await engine.destroy(); }
  });
}

test('removes verified nested fields and repeated widgets with one undo', async (t) => {
  const qpdf = await openQpdf(wasm);
  const engine = engineForTest();
  try {
    for (const merged of [false, true]) await t.test(merged ? 'merged widget' : 'separate widgets', async () => {
      const bytes = await nestedPageDeletionFormPdf({ merged });
      const original = bytes.slice();
      const doc = await engine.open({ kind: 'bytes', bytes });
      try {
        const { pages: [a, b, c] } = await doc.pages.list();
        const beforeBytes = await doc.download({ mode: 'rewrite' });
        const before = await pdfFacts(beforeBytes);
        const fields = formsTargetingDeletedPages(await doc.forms.list(), [b.ref]);
        const form = await inspect(blob(beforeBytes), fields);
        assert.deepEqual(form.fieldIds, fields.map(({ field }) => field.objectNumber));
        const ops = confirmedFormRemovalOps(fields, form.fieldIds);
        assert.deepEqual(ops.map(({ type }) => type), ['forms.delete', 'forms.deleteWidget', 'forms.deleteWidget']);
        const applied = await doc.apply({ ops: [...ops, { type: 'pages.delete', pages: [b.ref] }] });
        const copy = await doc.download({ mode: 'rewrite' });
        assert.equal(qpdfObjectEdits(qpdf, copy).passesStrictCheck(), true);
        const reopened = await engine.open({ kind: 'bytes', bytes: copy });
        const sharedName = 'Dispatch.Site.shared';
        try {
          const { responses, fields: remaining } = await nativeFacts(reopened);
          assert.deepEqual(responses, [['Dispatch.Site.kept', 'Alpha'], [sharedName, '00303']]);
          const shared = remaining.find(([name]) => name === sharedName)[1];
          assert.deepEqual(shared.widgets.map(({ page }) => page.objectNumber), [c.ref.objectNumber]);
          await reopened.forms.setValue(shared.ref, { value: '00771' });
          const after = await pdfFacts(await reopened.download({ mode: 'rewrite' }));
          assert.equal(after.fields[sharedName].value, '00771');
          assert.notEqual(after.fields[sharedName].placements[0].appearance, before.fields[sharedName].placements[1].appearance);
        } finally { await reopened.close(); }
        const { fields: after, pageObjects } = await pdfFacts(copy);
        assert.deepEqual(after, { 'Dispatch.Site.kept': before.fields['Dispatch.Site.kept'],
          [sharedName]: { ...before.fields[sharedName], placements: [before.fields[sharedName].placements[1]] },
          unplaced: before.fields.unplaced });
        assert.deepEqual(pageObjects, before.pageObjects.filter(({ ref }) => [a.ref.objectNumber, c.ref.objectNumber].includes(ref)));
        const saved = await load(copy);
        const model = saved.getForm().getTextField(sharedName).acroField;
        assert.equal(model.dict.has(key('FT')), false);
        const inherited = (name) => saved.context.lookup(model.getInheritableAttribute(key(name)));
        assert.equal(inherited('FT'), key('Tx'));
        assert.equal(inherited('Q').asNumber(), 1);
        assert.equal(inherited('DA').decodeText(), '/Helv 12 Tf 0 g');
        assert.equal(saved.getForm().acroForm.dict.lookup(key('DR')).lookup(key('Font')).lookup(key('Helv')).lookup(key('BaseFont')),
          key('Helvetica'));
        await doc.apply({ undoOf: applied.meta.opId });
        assert.deepEqual(await pdfFacts(await doc.download({ mode: 'rewrite' })), before);
        assert.deepEqual(bytes, original);
      } finally { await doc.close(); }
    });
  } finally { await engine.destroy(); }
});

test('requires unique verified ancestors for nested form removals', async () => {
  const bytes = await nestedPageDeletionFormPdf();
  const engine = engineForTest();
  const doc = await engine.open({ kind: 'bytes', bytes });
  try {
    const { pages: [, page] } = await doc.pages.list();
    const fields = formsTargetingDeletedPages(await doc.forms.list(), [page.ref]);
    assert.equal(fields.length, 2);
    assert.deepEqual((await inspect(blob(bytes), fields)).fieldIds, fields.map(({ field }) => field.objectNumber));
    const cases = {
      'shared nested ancestor': ({ pdf, section }) => pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Extra: { Private: section } })),
      'shared root ancestor': ({ pdf, group }) => pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Extra: { Private: group } })),
      'second root owner': ({ roots, section }) => roots.push(section),
      'alias object to ancestor': ({ pdf, section }) => {
        const alias = pdf.context.register(section);
        pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Extra: { Private: alias } }));
      },
      'ancestry cycle': ({ pdf, group, section }) => {
        pdf.context.lookup(group).set(key('Parent'), section);
        pdf.context.lookup(section).lookup(key('Kids')).push(group);
      },
      'repeated ownership': ({ kids }) => kids.push(kids.get(0)),
      'indirect branch kids': ({ pdf, section, kids }) => pdf.context.lookup(section).set(key('Kids'), pdf.context.register(kids)),
      'misbound sibling': ({ pdf, group, kids }) => kids.lookup(0).set(key('Parent'), group),
      'mismatched inherited type': ({ pdf, group }) => pdf.context.lookup(group).set(key('FT'), key('Ch')),
      'ambiguous partial names': ({ kids }) => kids.lookup(0).set(key('T'), PDFString.of('removed')),
      'rewritten parent name': ({ pdf, section }) => pdf.context.lookup(section).set(key('T'), PDFString.of('Changed')),
      'unsupported ancestor action': ({ pdf, section }) => pdf.context.lookup(section).set(key('AA'), pdf.context.obj({})),
      'ancestor current value': ({ pdf, group }) => pdf.context.lookup(group).set(key('V'), PDFString.of('Group value')),
      'ancestor default value': ({ pdf, section }) => pdf.context.lookup(section).set(key('DV'), PDFString.of('Group default')),
    };
    for (const [label, alter] of Object.entries(cases)) {
      const pdf = await load(bytes);
      const roots = pdf.getForm().acroForm.Fields();
      const group = roots.get(0), section = roots.lookup(0).lookup(key('Kids')).get(0);
      const kids = pdf.context.lookup(section).lookup(key('Kids'));
      alter({ pdf, roots, group, section, kids });
      assert.deepEqual((await inspect(blob(await save(pdf)), fields)).fieldIds, [], label);
    }
  } finally { await doc.close(); await engine.destroy(); }
});

test('leaves advanced and ambiguous forms on the ordinary page-deletion path', async () => {
  const source = await pageDeletionFormPdf();
  const engine = engineForTest();
  const document = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const { pages: [, removed] } = await document.pages.list();
    const form = await document.forms.list();
    const fields = formsTargetingDeletedPages(form, [removed.ref]);
    const [solo, shared] = fields.map(({ field }) => field.objectNumber);
    for (const formKind of ['none', 'xfa']) assert.deepEqual(formsTargetingDeletedPages({ ...form, formKind }, [removed.ref]), []);
    assert.deepEqual(formsTargetingDeletedPages({ ...form, calculationOrder: [fields[0].field] }, [removed.ref]), []);
    assert.deepEqual(formsTargetingDeletedPages({ ...form, needsAppearances: true }, [removed.ref]), []);
    const unreadable = form.fields.map((field) => field.name === 'removed' ? { ...field, widgets: [{ ...field.widgets[0], page: null }] } : field);
    assert.deepEqual(formsTargetingDeletedPages({ ...form, fields: unreadable }, [removed.ref]).map(({ field }) => field.objectNumber), [shared]);

    const cases = {
      'calculation order': ({ pdf, acro, field }) => acro.set(key('CO'), pdf.context.obj([field.ref])),
      XFA: ({ acro }) => acro.set(key('XFA'), PDFString.of('fixture data')),
      'tagged structure': ({ pdf }) => pdf.catalog.set(key('StructTreeRoot'), pdf.context.obj({ Type: 'StructTreeRoot' })),
      'deferred appearance': ({ pdf, acro }) => acro.set(key('NeedAppearances'), pdf.context.obj(true)),
      'document form action': ({ pdf }) => pdf.catalog.set(key('OpenAction'), pdf.context.obj({ S: 'ResetForm' })),
      'another page annotation ownership': ({ pdf, child }) => pdf.getPage(2).node.addAnnot(child),
      'inconsistent P placement': ({ pdf, child }) => pdf.context.lookup(child).set(key('P'), pdf.getPage(2).ref),
      'unknown incoming widget reference': ({ pdf, child }) => pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Fixture: { Private: child } })),
      'widget action dictionary': ({ pdf, child }) => pdf.context.lookup(child).set(key('AA'), pdf.context.obj({})),
      'unmatched nested field name': ({ pdf, acro, field }) => {
        const parent = pdf.context.register(pdf.context.obj({ T: PDFString.of('Group'), Kids: [field.ref] }));
        const topLevel = acro.lookup(key('Fields'));
        topLevel.set(topLevel.asArray().indexOf(field.ref), parent);
        field.dict.set(key('Parent'), parent);
      },
    };
    for (const [label, alter] of Object.entries(cases)) {
      const pdf = await load(source);
      const acro = pdf.catalog.lookup(key('AcroForm'));
      const field = pdf.getForm().getTextField('removed').acroField;
      alter({ pdf, acro, field, child: field.dict.lookup(key('Kids')).get(0) });
      const { fieldIds } = await inspect(blob(await save(pdf)), fields);
      assert.equal(fieldIds.includes(solo), false, label);
    }
    assert.deepEqual((await inspect(blob(source), fields)).fieldIds, [solo, shared]);
  } finally { await document.close(); await engine.destroy(); }
});

test('excludes indirect annotation arrays with unverified ownership or layout', async () => {
  const source = await pageDeletionFormPdf(false, { indirectPages: [1, 2] });
  const engine = engineForTest();
  const document = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const { pages: [, removed] } = await document.pages.list();
    const fields = formsTargetingDeletedPages(await document.forms.list(), [removed.ref]);
    const expected = fields.map(({ field }) => field.objectNumber);
    assert.deepEqual((await inspect(blob(source), fields)).fieldIds, expected);

    const cases = {
      'shared across pages': ({ pdf, ref }) => pdf.getPage(2).node.set(key('Annots'), ref),
      'second catalog edge': ({ pdf, ref }) => pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Fixture: { Private: ref } })),
      'edge through another indirect object': ({ pdf, ref }) => {
        const alias = pdf.context.register(ref);
        pdf.catalog.set(key('PieceInfo'), pdf.context.obj({ Fixture: { Private: alias } }));
      },
      'second trailer edge': ({ pdf, ref }) => { pdf.context.trailerInfo.Info = ref; },
      'self-referential array': ({ pdf, ref }) => pdf.context.lookup(ref).push(ref),
      'non-array target': ({ pdf, ref }) => pdf.context.assign(ref, pdf.context.obj({ Type: 'NotAnArray' })),
      'nonzero generation': ({ pdf, page, ref }) => {
        const later = PDFRef.of(ref.objectNumber, 1);
        pdf.context.assign(later, pdf.context.lookup(ref));
        pdf.context.delete(ref);
        page.node.set(key('Annots'), later);
      },
      'duplicate widget': ({ pdf, ref, child }) => pdf.context.lookup(ref).push(child),
      'calculation order': ({ pdf, field }) => pdf.catalog.lookup(key('AcroForm')).set(key('CO'), pdf.context.obj([field.ref])),
      'form action': ({ pdf }) => pdf.catalog.set(key('OpenAction'), pdf.context.obj({ S: 'ResetForm' })),
      'form structure': ({ pdf }) => pdf.catalog.set(key('StructTreeRoot'), pdf.context.obj({ Type: 'StructTreeRoot' })),
    };
    for (const [label, alter] of Object.entries(cases)) {
      const pdf = await load(source);
      const page = pdf.getPage(1);
      const field = pdf.getForm().getTextField('removed').acroField;
      alter({ pdf, page, ref: page.node.get(key('Annots')), field, child: field.dict.lookup(key('Kids')).get(0) });
      assert.deepEqual((await inspect(blob(await save(pdf)), fields)).fieldIds, [], label);
    }
    const wrongPage = await load(source);
    wrongPage.getForm().getTextField('removed').acroField.getWidgets()[0].dict.set(key('P'), wrongPage.getPage(2).ref);
    assert.deepEqual((await inspect(blob(await save(wrongPage)), fields)).fieldIds, expected.slice(1));
  } finally { await document.close(); await engine.destroy(); }
});

test('leaves document protection and signed inputs under the existing native permission checks', async () => {
  const source = await pageDeletionFormPdf();
  const engine = engineForTest();
  const permitted = await engine.open({ kind: 'bytes', bytes: source });
  const assemblyOnly = await engine.open({ kind: 'bytes', bytes: source }, { scope: ['doc.open', 'doc.pages.assemble', 'doc.forms.read'] });
  try {
    const { pages: [, page] } = await assemblyOnly.pages.list();
    const fields = formsTargetingDeletedPages(await permitted.forms.list(), [page.ref]);
    const permissions = editorToolPermissions({ assembleAllowed: true, editAllowed: false, fillAllowed: false });
    assert.equal(permissions.pages, true);
    assert.equal(permissions.design, false);
    assert.equal(mayRemovePageFormPlacements(permitted, permissions.design), false);
    assert.equal(mayRemovePageFormPlacements(assemblyOnly, true), false);
    assert.equal(assemblyOnly.security.allows('doc.pages.assemble'), true);
    await assert.rejects(assemblyOnly.apply({ ops: [...fields[0].ops, { type: 'pages.delete', pages: [page.ref] }] }),
      (error) => error.code === 'Forbidden' && error.details?.required === 'doc.forms.modify');
    assert.equal((await assemblyOnly.pages.list()).pages.length, 3);
    await assemblyOnly.pages.delete([page.ref]);
    assert.equal((await assemblyOnly.pages.list()).pages.length, 2);
    assert.ok((await assemblyOnly.forms.list()).fields.some(({ name }) => name === 'removed'));
    for (const path of ['fixtures/pdf-certificate-signatures/approved.pdf', 'pdf-password-fixture.pdf']) {
      const protectedPdf = await readFile(new URL(path, import.meta.url));
      assert.deepEqual(await inspect(blob(protectedPdf), fields), { keys: [], fieldIds: [] });
    }
  } finally { await assemblyOnly.close(); await permitted.close(); await engine.destroy(); }
});

async function checkEncodedNames(wrapped, modern) {
  const engine = engineForTest();
  try {
    for (const nested of [false, true]) {
      const pdf = await load(await (nested ? nestedPageDeletionFormPdf() : pageDeletionFormPdf()));
      const removed = pdf.getForm().getTextField(nested ? 'Dispatch.Site.removed' : 'removed').acroField;
      removed.dict.set(key('T'), wrapped('removed item'));
      if (nested) removed.getParent().dict.set(key('T'), wrapped('Site'));
      const legacy = modern && await save(pdf);
      if (modern) pdf.catalog.set(key('Version'), key('2.0'));
      const bytes = await save(pdf);
      const doc = await engine.open({ kind: 'bytes', bytes });
      try {
        const { pages: [, page] } = await doc.pages.list();
        const fields = formsTargetingDeletedPages(await doc.forms.list(), [page.ref]);
        assert.deepEqual(fields.map(field => field.name), nested ?
          ['Dispatch.Site.removed item', 'Dispatch.Site.shared'] : ['removed item', 'shared']);
        assert.deepEqual((await inspect(blob(bytes), fields)).fieldIds, fields.map(({ field }) => field.objectNumber));
        if (legacy) {
          const expected = nested ? [] : [fields[1].field.objectNumber];
          assert.deepEqual((await inspect(blob(legacy), fields)).fieldIds, expected);
        }
        if (nested) {
          removed.getParent().Kids().lookup(0).set(key('T'), PDFString.of('removed item'));
          assert.deepEqual((await inspect(blob(await save(pdf)), fields)).fieldIds, []);
        }
      } finally { await doc.close(); }
    }
  } finally { await engine.destroy(); }
}

test('matches line-wrapped hexadecimal names to native fields without admitting ambiguous siblings', () =>
  checkEncodedNames(value => PDFHexString.of(PDFHexString.fromText(value).asString().replace(/.{7}/gu, '$&\n')), false));

test('matches UTF-8 field names only in PDF 2.0 and rejects duplicate legacy sibling names', () =>
  checkEncodedNames(value => PDFHexString.of(Buffer.from('\uFEFF' + value).toString('hex')), true));
