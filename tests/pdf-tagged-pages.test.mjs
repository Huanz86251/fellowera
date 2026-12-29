import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { decodePdfTextString } from '../src/pdf/pdf-object-graph.js';
import { pdfVersion, saveRewritablePdf } from '../src/pdf/rewritable-pdf.js';
import { repairDeletedPageRelations, transferPageTags } from '../src/pdf/tagged-pages.js';
import { createPageTagBindings, structureParentEntries, tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { pageDeletionBookmarksPdf } from './pdf-page-delete-links-fixture.mjs';
import { fixtureReadingTags, taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;

async function insertedPages({ keepTags = true, broken = false, pdf2 = false } = {}) {
  const [original, imported] = await Promise.all([taggedPagesPdf('Destination', { interactive: false }),
    taggedPagesPdf('Source', { language: 'fr-CA', broken })]);
  if (pdf2) imported.set(new TextEncoder().encode('%PDF-2.0'));
  const [target, source] = await Promise.all([PDFDocument.load(original), PDFDocument.load(imported)]);
  const selected = await target.copyPages(source, [1, 0]);
  selected.forEach((page, index) => target.insertPage(index + 1, page));
  const file = new File([imported], 'Source.pdf', { type: 'application/pdf' });
  return transferPageTags(await target.save(), [{ file, keepTags, mapping: [{ from: 2, to: 1 }, { from: 1, to: 2 }] }]);
}

test('source tags follow selected reading order with distinct page, link and form owners', async () => {
  const { bytes, taggedPages } = await insertedPages();
  assert.equal(taggedPages, 2);
  const pdf = await PDFDocument.load(bytes);
  const root = tagValue(pdf.catalog, 'StructTreeRoot'), document = tagValue(root, 'K');
  const [first, source, last] = tagEntries(document, 'K').map((entry) => pdf.context.lookup(entry));
  const [secondSourcePage, firstSourcePage] = tagEntries(source, 'K').map((entry) => pdf.context.lookup(entry));
  const [heading, link, figure] = tagEntries(secondSourcePage, 'K').map((entry) => pdf.context.lookup(entry));
  const body = tagValue(firstSourcePage, 'K').lookup(0);
  const pages = pdf.getPages();
  const firstHeading = tagValue(first, 'K').lookup(0);
  const lastHeading = tagValue(last, 'K').lookup(0);
  assert.equal(firstHeading.get(name('Pg')), pages[0].ref);
  assert.equal(lastHeading.get(name('Pg')), pages[3].ref);
  assert.equal(tagValue(source, 'Lang').decodeText(), 'fr-CA');
  assert.equal(tagValue(heading, 'S'), name('H1'));
  assert.equal(tagValue(heading, 'K').lookup(0).get(name('Pg')), pages[1].ref);
  assert.equal(tagValue(body, 'K').lookup(0).get(name('Pg')), pages[2].ref);
  assert.equal(tagValue(heading, 'ID').decodeText(), 'heading-2-2');
  const idEntries = tagValue(tagValue(root, 'IDTree'), 'Names');
  assert.equal(idEntries.lookup(6).decodeText(), 'heading-2-2');
  assert.equal(idEntries.lookup(7), heading);
  assert.equal(tagValue(tagValue(root, 'ClassMap'), tagValue(heading, 'C').decodeText()).lookup(name('SpaceAfter')).asNumber(), 12);
  assert.equal(tagValue(pages[1].node, 'Tabs'), name('S'));

  const parents = tagValue(tagValue(root, 'ParentTree'), 'Nums');
  const byKey = new Map();
  for (let index = 0; index < parents.size(); index += 2) byKey.set(parents.lookup(index).asNumber(), parents.lookup(index + 1));
  const keys = pages.map((page) => tagValue(page.node, 'StructParents').asNumber());
  assert.equal(keys[0], 0);
  assert.equal(keys[3], 1);
  assert.equal(new Set(keys).size, 4);
  const annotation = pages[1].node.Annots().lookup(0);
  assert.equal(tagValue(link, 'K').lookup(1).lookup(name('Obj')), annotation);
  assert.equal(byKey.get(tagValue(annotation, 'StructParent').asNumber()), link);
  assert.equal(byKey.get(keys[1]).lookup(0), heading);
  assert.equal(byKey.get(keys[1]).lookup(1), link);
  const form = tagValue(figure, 'K').lookup(0).lookup(name('Stm'));
  assert.equal(byKey.get(tagValue(form.dict, 'StructParents').asNumber()).lookup(0), figure);
  assert.equal(tagValue(figure, 'Alt').decodeText(), '图形说明');
  assert.equal(tagValue(figure, 'Ref').lookup(0), heading);
});

test('pages-only insertion clears stale source associations without changing the destination tree', async () => {
  const { bytes, taggedPages } = await insertedPages({ keepTags: false });
  assert.equal(taggedPages, 0);
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages();
  assert.equal(tagValue(pages[0].node, 'StructParents').asNumber(), 0);
  assert.equal(tagValue(pages[3].node, 'StructParents').asNumber(), 1);
  assert.equal(tagValue(pages[1].node, 'StructParents'), undefined);
  assert.equal(tagValue(pages[2].node, 'StructParents'), undefined);
  assert.equal(tagValue(pages[1].node.Annots().lookup(0), 'StructParent'), undefined);
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  assert.equal(tagValue(tagValue(root, 'K'), 'K').size(), 2);
});

test('a marked-content mismatch is rejected before a rewritten file can be adopted', async () => {
  await assert.rejects(insertedPages({ broken: true }), /inconsistent structure parent/);
});

test('keeps the effective PDF 2.0 version of rewritten originals and imported structure', async () => {
  const original = await taggedPagesPdf('PDF 2.0 original');
  original.set(new TextEncoder().encode('%PDF-2.0'));
  const rewritten = await saveRewritablePdf(await PDFDocument.load(original));
  assert.equal(pdfVersion(await PDFDocument.load(rewritten)), 2);
  const { bytes } = await insertedPages({ pdf2: true });
  assert.equal(pdfVersion(await PDFDocument.load(bytes)), 2);
});

test('writes bounded structure index leaves for long tagged inputs in an untagged destination', async () => {
  const bytes = await taggedPagesPdf('Source', { interactive: false, pageCount: 70 });
  const source = await PDFDocument.load(bytes);
  const target = await PDFDocument.create();
  target.addPage([350, 480]);
  const pages = await target.copyPages(source, source.getPageIndices());
  pages.forEach((page) => target.addPage(page));
  const result = await transferPageTags(await target.save(), [{ file: new File([bytes], 'Long guide.pdf'), keepTags: true,
    mapping: pages.map((_, index) => ({ from: index + 1, to: index + 1 })),
  }]);
  assert.equal(result.taggedPages, 70);
  const pdf = await PDFDocument.load(result.bytes);
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  assert.equal(tagValue(tagValue(root, 'K'), 'S'), name('Document'));
  const parents = tagEntries(tagValue(root, 'ParentTree'), 'Kids').map((ref) => pdf.context.lookup(ref));
  assert.deepEqual(parents.map((node) => tagValue(node, 'Nums').size()), [128, 12]);
  assert.deepEqual(parents.map((node) => tagEntries(node, 'Limits').map((item) => item.asNumber())), [[0, 63], [64, 69]]);
  assert.equal(tagValue(pdf.getPage(0).node, 'StructParents'), undefined);
});

async function interruptStructure(role) {
  const base = await PDFDocument.load(await taggedPagesPdf('Destination', { interactive: false }));
  const bytes = await taggedPagesPdf('Source', { interactive: false });
  const donor = await PDFDocument.load(bytes);
  const { context, catalog } = base;
  const root = tagValue(catalog, 'StructTreeRoot'), document = tagValue(root, 'K');
  const parent = root.get(name('K'));
  const spanning = context.nextRef();
  const associations = [], children = [];
  for (const [index, page] of base.getPages().entries()) {
    const content = context.obj({ Type: 'MCR', Pg: page.ref, MCID: 0 });
    if (role === 'P') {
      children.push(content);
      associations.push(index, [spanning]);
    } else {
      const row = context.nextRef();
      const cell = context.register(context.obj({ Type: 'StructElem', S: 'TD', P: row, K: content }));
      context.assign(row, context.obj({ Type: 'StructElem', S: 'TR', P: spanning, K: cell }));
      children.push(row);
      associations.push(index, [cell]);
    }
  }
  context.assign(spanning, context.obj({ Type: 'StructElem', S: role, P: parent, K: children }));
  document.set(name('K'), spanning);
  root.delete(name('IDTree'));
  root.set(name('ParentTree'), context.obj({ Nums: associations }));
  const [copied] = await base.copyPages(donor, [0]);
  base.insertPage(1, copied);
  const result = await transferPageTags(await base.save(), [{ file: new File([bytes], 'Source.pdf'), keepTags: true,
    mapping: [{ from: 1, to: 1 }],
  }]);
  return PDFDocument.load(result.bytes);
}

test('splits an interrupted paragraph and reassigns the marked content on the following page', async () => {
  const pdf = await interruptStructure('P');
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  const children = tagEntries(tagValue(root, 'K'), 'K');
  const [first, inserted, last] = children.map((ref) => pdf.context.lookup(ref));
  assert.deepEqual([first, inserted, last].map((entry) => tagValue(entry, 'S')), [name('P'), name('Part'), name('P')]);
  assert.equal(tagValue(first, 'K').lookup(0).get(name('Pg')), pdf.getPage(0).ref);
  assert.equal(tagValue(last, 'K').lookup(0).get(name('Pg')), pdf.getPage(2).ref);
  const index = tagValue(tagValue(root, 'ParentTree'), 'Nums');
  assert.equal(index.lookup(1).get(0), children[0]);
  assert.equal(index.lookup(3).get(0), children[2]);
});

test('refuses to misorder a connected table split by the inserted pages', async () => {
  await assert.rejects(interruptStructure('Table'), /divides a connected destination structure/);
});

test('matches colocated link objects by stable identity rather than annotation order', async () => {
  const source = await PDFDocument.load(await taggedPagesPdf('Source'));
  const page = source.getPage(1), first = page.node.Annots().lookup(0);
  const second = first.clone(source.context);
  second.set(name('Contents'), PDFString.of('Second reference'));
  second.set(name('A'), source.context.obj({ S: 'URI', URI: PDFString.of('https://example.com/second') }));
  page.node.addAnnot(source.context.register(second));
  const target = await PDFDocument.create();
  const [copy] = await target.copyPages(source, [1]);
  target.addPage(copy);
  const annotations = copy.node.Annots();
  const [a, b] = annotations.asArray();
  annotations.set(0, b);
  annotations.set(1, a);
  assert.equal(createPageTagBindings(page, copy).objectCopy(first).ref, a);
  assert.equal(createPageTagBindings(page, copy).objectCopy(second).ref, b);
  second.set(name('Contents'), first.get(name('Contents')));
  second.set(name('A'), first.get(name('A')));
  assert.throws(() => createPageTagBindings(page, copy).objectCopy(first), /could not be matched/);
});

const openTaggedFixture = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function detachFixturePage(pdf, index) {
  const { ref } = pdf.getPage(index);
  pdf.removePage(index);
  return { ref, bytes: await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }) };
}

const headingIds = pdf => tagValue(tagValue(tagValue(pdf.catalog, 'StructTreeRoot'), 'IDTree'), 'Names');
const spacedHeadingId = number => PDFHexString.of('68 65\t61 64 69 6e 67\r\n2d 3' + number);

test('matches literal and spaced hexadecimal structure IDs when deleting another page', async () => {
  const pdf = await openTaggedFixture(await taggedPagesPdf('Dispatch', { pageCount: 3, interactive: false }));
  const pairs = headingIds(pdf);
  pairs.set(0, spacedHeadingId(1));
  pairs.lookup(5).set(name('ID'), spacedHeadingId(3));
  const { bytes, ref } = await detachFixturePage(pdf, 1);
  const repaired = await repairDeletedPageRelations(bytes, [ref.objectNumber]);
  const output = await openTaggedFixture(repaired.bytes);
  const ids = headingIds(output);
  assert.equal(ids.size(), 4);
  for (const [index, label] of ['heading-1', 'heading-3'].entries()) {
    const heading = ids.lookup(2 * index + 1);
    assert.equal(decodePdfTextString(ids.lookup(2 * index)), label);
    assert.equal(decodePdfTextString(tagValue(heading, 'ID')), label);
    assert.equal(heading.get(name('Pg')), output.getPage(index).ref);
  }
});

test('rejects out-of-order, duplicate and mismatched structure IDs despite hexadecimal whitespace', async () => {
  const source = await taggedPagesPdf('Dispatch', { pageCount: 3, interactive: false });
  for (const [key, id] of [[4, 4], [2, 2], [1, 3]]) {
    const pdf = await openTaggedFixture(source);
    const pairs = headingIds(pdf);
    pairs.set(0, spacedHeadingId(key));
    pairs.lookup(1).set(name('ID'), spacedHeadingId(id));
    const { bytes, ref } = await detachFixturePage(pdf, 1);
    await assert.rejects(repairDeletedPageRelations(bytes, [ref.objectNumber]), /identifiers could not be verified/);
  }
});

test('reserves unique heading IDs and sorts their decoded bytes when inserting tagged pages', async () => {
  const original = await taggedPagesPdf('Dispatch', { pageCount: 3, interactive: false });
  const target = await openTaggedFixture(original), source = await openTaggedFixture(original);
  for (const pdf of [target, source]) {
    const pairs = headingIds(pdf);
    pairs.set(4, spacedHeadingId(3));
    pairs.lookup(5).set(name('ID'), spacedHeadingId(3));
  }
  const [copy] = await target.copyPages(source, [2]);
  target.addPage(copy);
  const file = new File([await source.save()], 'Dispatch.pdf', { type: 'application/pdf' });
  const { bytes } = await transferPageTags(await target.save(), [{ file, keepTags: true, mapping: [{ from: 3, to: 3 }] }]);
  const output = await openTaggedFixture(bytes);
  const pairs = headingIds(output);
  const ids = pairs.asArray().filter((_, index) => index % 2 === 0).map(key => decodePdfTextString(key));
  assert.deepEqual(ids, ['heading-1', 'heading-2', 'heading-3', 'heading-3-2']);
  assert.equal(tagValue(pairs.lookup(7), 'ID').decodeText(), 'heading-3-2');
  assert.equal(tagValue(pairs.lookup(7), 'K').lookup(0).get(name('Pg')), output.getPage(3).ref);
});

test('removes a detached reading tag while keeping live heading bindings, navigation, and form values', async () => {
  const pdf = await openTaggedFixture(await pageDeletionBookmarksPdf());
  const { bytes: before, ref } = await detachFixturePage(pdf, 1);
  const exact = before.slice();
  const { bytes } = await repairDeletedPageRelations(before, [ref.objectNumber]);
  assert.deepEqual(before, exact);
  const output = await openTaggedFixture(bytes);
  const root = tagValue(output.catalog, 'StructTreeRoot');
  const pages = output.getPages();
  const [document] = tagEntries(root, 'K');
  const sections = tagEntries(output.context.lookup(document), 'K').map((entry) => output.context.lookup(entry));
  const headings = sections.map((section) => output.context.lookup(tagEntries(section, 'K')[0]));
  assert.deepEqual(headings.map((heading) => heading.get(name('Pg'))), pages.map((page) => page.ref));
  assert.deepEqual(headings.map((heading) => tagValue(heading, 'ID').decodeText()), ['heading-1', 'heading-3', 'heading-4']);
  assert.deepEqual([...structureParentEntries(root).keys()], [0, 2, 3, 4, 5]);
  const ids = tagEntries(tagValue(root, 'IDTree'), 'Names').map((entry) => output.context.lookup(entry));
  assert.deepEqual(ids.filter((_, index) => index % 2 === 1), headings);
  const annotation = pages[2].node.Annots().lookup(0);
  const linkedTag = output.context.lookup(structureParentEntries(root).get(4));
  assert.equal(tagValue(linkedTag, 'K').lookup(1).lookup(name('Obj')), annotation);
  assert.equal(tagValue(root, 'RoleMap').lookup(name('ReportHeading')), name('H1'));
  assert.equal(output.getForm().getTextField('Retained field').getText(), '00072');
  for (const key of ['Dests', 'Names', 'Outlines', 'PageLabels']) {
    assert.equal(String(output.catalog.lookup(name(key))), String(pdf.catalog.lookup(name(key))), key);
  }
  assert.equal(tagValue(output.context.lookup(ref), 'Type'), name('Page'));
  const reading = JSON.stringify(await fixtureReadingTags(bytes, 2));
  assert.match(reading, /Navigation sheet page 3/u);
  assert.doesNotMatch(reading, /Navigation sheet page 2/u);
});

test('removes the deleted page’s OBJR and Form XObject bindings when the tag tree was their remaining owner', async () => {
  const pdf = await openTaggedFixture(await taggedPagesPdf('Reference', { pageCount: 4 }));
  const annotation = pdf.getPage(3).node.Annots().get(0);
  const { bytes: before, ref } = await detachFixturePage(pdf, 3);
  const { bytes } = await repairDeletedPageRelations(before, [ref.objectNumber]);
  const output = await openTaggedFixture(bytes);
  assert.equal(output.context.lookup(ref), undefined);
  assert.equal(output.context.lookup(annotation), undefined);
  assert.deepEqual([...structureParentEntries(tagValue(output.catalog, 'StructTreeRoot')).keys()], [0, 1, 2]);
  assert.deepEqual(output.getPages().map((page) => tagValue(page.node, 'StructParents').asNumber()), [0, 1, 2]);
});

test('repairs a named target when native saving already discarded another deleted page', async () => {
  const pdf = await PDFDocument.create();
  const kept = pdf.addPage().ref;
  const linked = pdf.addPage().ref;
  const discarded = pdf.addPage().ref;
  pdf.catalog.set(name('Dests'), pdf.context.obj({ chapter: [linked, 'Fit'] }));
  pdf.removePage(2);
  pdf.removePage(1);
  pdf.context.delete(discarded);
  const before = await pdf.save({ useObjectStreams: false });
  const { bytes } = await repairDeletedPageRelations(before, [linked.objectNumber, discarded.objectNumber], true);
  const saved = await openTaggedFixture(bytes);
  assert.deepEqual(saved.getPages().map(({ ref }) => ref), [kept]);
  assert.equal(saved.catalog.has(name('Dests')), false);
  assert.equal(saved.context.lookup(linked), undefined);
});

test('clears either explicit catalog opening form when its verified page is detached', async () => {
  for (const kind of ['array', 'action']) {
    const pdf = await PDFDocument.create();
    const { catalog, context } = pdf;
    const retained = pdf.addPage();
    const removed = pdf.addPage();
    const appendix = pdf.addPage();
    const destination = context.obj([removed.ref, 'XYZ', 45, 450, 1.25]);
    const opening = kind === 'array' ? destination : context.register(context.obj({ Type: 'Action', S: 'GoTo', D: destination }));
    catalog.set(name('OpenAction'), opening);
    catalog.set(name('PageLayout'), name('SinglePage'));
    catalog.set(name('PageMode'), name('UseThumbs'));
    assert.deepEqual(await repairDeletedPageRelations(await pdf.save(), [removed.ref.objectNumber]), {});
    const { bytes: before } = await detachFixturePage(pdf, 1);
    const exact = before.slice();
    const { bytes } = await repairDeletedPageRelations(before, [removed.ref.objectNumber]);
    assert.ok(bytes, kind);
    const saved = await openTaggedFixture(bytes);
    assert.deepEqual(before, exact);
    assert.deepEqual(saved.getPages().map(({ ref }) => ref), [retained.ref, appendix.ref]);
    assert.equal(saved.catalog.has(name('OpenAction')), false);
    assert.equal(saved.context.lookup(removed.ref), undefined);
    assert.equal(saved.catalog.lookup(name('PageLayout')), name('SinglePage'));
    assert.equal(saved.catalog.lookup(name('PageMode')), name('UseThumbs'));
  }
});

test('leaves shared opening action objects intact when clearing their catalog owner', async () => {
  const pdf = await PDFDocument.create();
  const { catalog, context } = pdf;
  const retained = pdf.addPage();
  const removed = pdf.addPage();
  const action = context.register(context.obj({ Type: 'Action', S: 'GoTo', D: [removed.ref, 'Fit'] }));
  catalog.set(name('OpenAction'), action);
  retained.node.set(name('AA'), context.obj({ O: action }));
  const { bytes: before } = await detachFixturePage(pdf, 1);
  const { bytes } = await repairDeletedPageRelations(before, [removed.ref.objectNumber]);
  assert.ok(bytes);
  const saved = await openTaggedFixture(bytes);
  assert.equal(saved.catalog.has(name('OpenAction')), false);
  assert.equal(tagValue(saved.getPage(0).node, 'AA').get(name('O')), action);
  assert.equal(saved.context.lookup(action).toString(), context.lookup(action).toString());
  assert.ok(saved.context.lookup(removed.ref));
});

test('retains opening actions with live targets, successors, external targets or unknown entries', async () => {
  for (const kind of ['surviving', 'chained', 'external', 'additional']) {
    const pdf = await PDFDocument.create();
    const { catalog, context } = pdf;
    const retained = pdf.addPage();
    const removed = pdf.addPage();
    const external = { S: 'URI', URI: PDFString.of('https://example.invalid/field-brief') };
    const actions = {
      surviving: [retained.ref, 'Fit'],
      chained: { S: 'GoTo', D: [removed.ref, 'Fit'], Next: external },
      external,
      additional: { S: 'GoTo', D: [removed.ref, 'Fit'], Unknown: true },
    };
    catalog.set(name('OpenAction'), context.obj(actions[kind]));
    const { bytes } = await detachFixturePage(pdf, 1);
    assert.deepEqual(await repairDeletedPageRelations(bytes, [removed.ref.objectNumber]), {}, kind);
  }
});

test('declines ambiguous deleted page tags and requires a still-detached plain source', async () => {
  const source = await taggedPagesPdf('Shared', { pageCount: 4 });
  const live = await openTaggedFixture(source);
  assert.deepEqual(await repairDeletedPageRelations(source, [live.getPage(1).ref.objectNumber]), {});
  assert.deepEqual(await repairDeletedPageRelations(source, [1, 1]), {});
  for (const path of ['fixtures/pdf-certificate-signatures/approved.pdf', 'pdf-password-fixture.pdf']) {
    assert.deepEqual(await repairDeletedPageRelations(await readFile(new URL(path, import.meta.url)), [11]), {});
  }
  for (const [kind, reason] of [
    ['page', /still refers to a removed page/], ['Alt', /divides a description/], ['ActualText', /divides a description/],
    ['id', /identifiers could not be verified/], ['annotation', /shares content with a retained page/],
  ]) {
    const pdf = await openTaggedFixture(source);
    const { context } = pdf;
    const root = tagValue(pdf.catalog, 'StructTreeRoot');
    let index = 1;
    if (kind === 'id') {
      const pairs = tagValue(tagValue(root, 'IDTree'), 'Names').asArray();
      const kids = [pairs.slice(0, 4), pairs.slice(4)].map((rows) => context.register(context.obj({
        Names: rows, Limits: [rows[0], rows.at(-2)],
      })));
      root.set(name('IDTree'), context.obj({ Kids: kids }));
    } else if (kind === 'annotation') {
      index = 3;
      pdf.getPage(2).node.addAnnot(pdf.getPage(3).node.Annots().get(0));
    } else {
      const kids = tagValue(tagValue(root, 'K'), 'K');
      const parentRef = kids.get(1), retainedRef = kids.get(2);
      const parent = context.lookup(parentRef);
      parent.set(name('K'), context.obj([...tagEntries(parent, 'K'), retainedRef]));
      context.lookup(retainedRef).set(name('P'), parentRef);
      kids.remove(2);
      if (kind === 'page') parent.set(name('Pg'), pdf.getPage(1).ref);
      else parent.set(name(kind), PDFString.of('Shared wording'));
    }
    const { bytes, ref } = await detachFixturePage(pdf, index);
    await assert.rejects(repairDeletedPageRelations(bytes, [ref.objectNumber]), reason, kind);
  }
});
