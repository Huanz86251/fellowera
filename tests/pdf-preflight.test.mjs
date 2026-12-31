import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { inspectPreflightPage } from '../src/pdf/preflight-content.js';
import { preflightReference } from '../src/pdf/preflight-copy.js';
import { pdfTreePairs } from '../src/pdf/pdf-object-graph.js';
import { writePreflightDescriptions } from '../src/pdf/preflight-description-copy.js';
import { collectPreflightFields } from '../src/pdf/preflight-fields.js';
import { collectPreflightFigures } from '../src/pdf/preflight-figures.js';
import { buildPreflightFindings } from '../src/pdf/preflight-findings.js';
import { declaredProfile, findPreflightProfile } from '../src/pdf/xmp-packet.js';
import { writePreflightObjectCopy } from '../src/pdf/preflight-object-copy.js';
import { inspectPreflightOrder, planReadingOrder } from '../src/pdf/preflight-order.js';
import { collectPreflightTables, planTableHeaders } from '../src/pdf/preflight-tables.js';
import { readTaggedPage, taggedPageOrder } from '../src/pdf/preflight-reading.js';
import { inspectPreflightDocument, readPreflightXmp } from '../src/pdf/preflight-structure.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { makeControlDescriptionFixture, makeFieldDescriptionFixture, makeFigureDescriptionFixture, makePreflightFixture,
  makeReadingOrderFixture, makeTableHeaderFixture, sampleClaims } from './pdf-preflight-fixture.mjs';

const qpdfWasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

const tables = (pdf, scope = [1, 2]) => collectPreflightTables(pdf, pdf.getPages(), { scope: new Set(scope), review: true });
const tableChange = (table, cell, options) => ({
  table: table.path, path: cell.path, id: cell.id, role: cell.role, scope: cell.scope,
  headers: cell.headers?.map(({ key }) => key) ?? null, ...options,
});

test('scopes table findings by physical page and preserves class spans and explicit headers', async () => {
  const pdf = await PDFDocument.load(await makeTableHeaderFixture(), { updateMetadata: false });
  const result = tables(pdf);
  assert.equal(result.missing, 3);
  assert.equal(result.unresolved, 1);
  assert.deepEqual(result.issuePages, [1, 2]);
  const [table] = result.records;
  assert.deepEqual(table.pages, [1, 2]);
  assert.deepEqual(table.cells.map(({ row, column, rowSpan, colSpan }) => [row, column, rowSpan, colSpan]), [
    [0, 0, 1, 1], [0, 1, 1, 2], [1, 0, 2, 1], [1, 1, 1, 1], [1, 2, 1, 1], [2, 1, 1, 1], [2, 2, 1, 1],
  ]);
  assert.deepEqual(table.cells[5].headers.map(({ label }) => label), ['route-header', 'period-header']);
  assert.equal(tables(pdf, [2]).missing, 1);
  assert.equal(tables(pdf, [2]).unresolved, 0);
  assert.deepEqual(tables(pdf, [2]).issuePages, [2]);
});

test('keeps language, figure descriptions, reading order and field names through wrapped hex strings', async () => {
  const name = PDFName.of;
  const input = await makeFieldDescriptionFixture();
  const open = bytes => PDFDocument.load(bytes, { updateMetadata: false });
  const pdf = await open(input);
  const wrap = text => PDFHexString.of(PDFHexString.fromText(text).asString().match(/../gu).join(' \r\n'));
  const read = source => {
    const pages = source.getPages();
    const scope = new Set([1, 2]);
    const { language, identifier, fieldReview, figureReview } = inspectPreflightDocument(source, pages, scope);
    const order = inspectPreflightOrder(source, pages).groups.flatMap(group => group.members.map(member => member.title));
    return { language, identifier, fieldReview, figureReview, order };
  };
  const before = read(pdf);
  assert.equal(before.language, 'en');
  assert.ok(before.fieldReview.records.some(field => field.name === 'Dispatch.route'));
  assert.ok(before.figureReview.records.some(item => item.description === 'Earlier regional total'));
  assert.ok(before.order.includes('Earlier regional total'));
  pdf.catalog.set(name('Lang'), wrap('en'));
  for (const [, entry] of pdf.context.enumerateIndirectObjects()) {
    if (!(entry instanceof PDFDict)) continue;
    for (const key of ['T', 'TU', 'Alt', 'ActualText']) {
      const value = entry.lookup(name(key));
      if (value instanceof PDFString || value instanceof PDFHexString) entry.set(name(key), wrap(value.decodeText()));
    }
  }
  const saved = await open(await pdf.save({ updateFieldAppearances: false }));
  assert.deepEqual(read(saved), before);
  saved.context.trailerInfo.ID = saved.context.obj([PDFHexString.of(' \t\n'), PDFHexString.of('00')]);
  assert.equal(read(saved).identifier, false);
});

test('matches PDF table header references by bytes when hex strings wrap across lines', async () => {
  const pdf = await PDFDocument.load(await makeTableHeaderFixture({ spacedHeaders: true }), { updateMetadata: false });
  const second = tables(pdf, [2]);
  assert.equal(second.unresolved, 0);
  const { cells } = second.records[0];
  assert.deepEqual(cells[5].headers.map(entry => entry.label), ['route-header', 'period-header']);
  assert.deepEqual(cells[5].headers.map(entry => entry.key), [cells[2].identity, cells[1].identity]);
  assert.equal(tables(pdf).unresolved, 1, 'An unrelated missing header should still be reported');
});

test('sets linked and scoped headers on verified cells with isolated shared attributes', async () => {
  const bytes = await makeTableHeaderFixture();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const [table] = tables(pdf).records;
  const [title, period, route, arrival, total] = table.cells;
  const changes = [
    tableChange(table, title, { scope: 'Column' }), tableChange(table, period, { scope: 'Column' }),
    tableChange(table, route, { scope: 'Row' }),
    tableChange(table, arrival, { headers: [route.identity, period.identity] }),
  ];
  const output = await writePreflightObjectCopy(await openQpdf(qpdfWasm), bytes, (source, pages) => ({
    plans: [planTableHeaders(source, pages, changes)], counts: { tableCells: changes.length },
  }));
  const restored = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const after = tables(restored);
  assert.equal(after.missing, 0);
  assert.equal(after.unresolved, 0);
  assert.deepEqual(after.records[0].cells.map(({ scope }) => scope), ['Column', 'Column', 'Row', null, null, null, null]);
  assert.deepEqual(after.records[0].cells[3].headers, after.records[0].cells[5].headers);
  assert.equal(after.records[0].cells[1].colSpan, 2);
  assert.equal(after.records[0].cells[2].rowSpan, 2);
  assert.deepEqual(restored.getPage(0).getCropBox(), pdf.getPage(0).getCropBox());
  assert.equal(restored.getForm().getTextField('Route code').getText(), '00047');

  assert.throws(() => planTableHeaders(pdf, pdf.getPages(), [tableChange(table, route, { role: 'TD' })]), /refers to/u);
  assert.throws(() => planTableHeaders(pdf, pdf.getPages(), [
    tableChange(table, total, { headers: [arrival.headers[0].key] }),
  ]), /cannot be resolved/u);
  assert.throws(() => planTableHeaders(pdf, pdf.getPages(), [
    tableChange(table, route, { headers: [period.identity] }),
    tableChange(table, period, { headers: [route.identity] }),
  ]), /create a cycle/u);
  const promoted = await writePreflightObjectCopy(await openQpdf(qpdfWasm), bytes, (source, pages) => ({
    plans: [planTableHeaders(source, pages, [tableChange(table, total, { role: 'TH', scope: 'Column' })])],
    counts: { tableCells: 1 },
  }));
  const checked = await PDFDocument.load(promoted.bytes, { updateMetadata: false });
  assert.equal(tables(checked).records[0].cells[4].role, 'TH');
});

test('adds only referenced header IDs and retains the byte strings and owners in a nested name tree', async () => {
  const bytes = await makeTableHeaderFixture({ extraIdentifiers: 65 });
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const [table] = tables(pdf).records;
  const [label, period, , arrival, early, , late] = table.cells;
  assert.equal(label.canAssignIdentifier, true);
  assert.equal(label.identity, null);
  const link = { path: label.path };
  const changes = [tableChange(table, early, { role: 'TH', headers: [link] }),
    tableChange(table, arrival, { headers: [link, period.identity] }),
    tableChange(table, late, { headers: [link, { path: early.path }] })];
  assert.throws(() => planTableHeaders(pdf, pdf.getPages(), [changes[0],
    tableChange(table, label, { headers: [{ path: early.path }] })]), /create a cycle/u);
  assert.throws(() => planTableHeaders(pdf, pdf.getPages(), [tableChange(table, late, { headers: [link, link] })]), /selected twice/u);
  const output = await writePreflightObjectCopy(await openQpdf(qpdfWasm), bytes, (source, pages) => ({
    plans: [planTableHeaders(source, pages, changes)], counts: { tableCells: changes.length },
  }));
  const copy = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const report = tables(copy);
  assert.equal(report.missing, 0);
  assert.equal(report.unresolved, 0);
  const cells = report.records[0].cells;
  assert.equal(cells[0].identityLabel, 'FellowEra table header 2');
  assert.equal(cells[4].identityLabel, 'FellowEra table header 3');
  assert.deepEqual(cells[6].headers.map(({ key }) => key), [cells[0].identity, cells[4].identity]);
  assert.equal(cells[5].headers[0].key, table.cells[5].headers[0].key);
  const names = (document) => {
    const key = PDFName.of;
    const tree = document.catalog.lookup(key('StructTreeRoot')).lookup(key('IDTree'));
    assert.ok(tree.has(key('Kids')));
    return new Map(pdfTreePairs(tree, 'Names', 120_000).map(([name, ref]) => {
      const element = document.context.lookup(ref);
      const hex = Buffer.from(name.asBytes()).toString('hex');
      assert.equal(hex, Buffer.from(element.lookup(key('ID')).asBytes()).toString('hex'));
      return [hex, element.lookup(key('S')).decodeText()];
    }));
  };
  const before = names(pdf), after = names(copy);
  assert.equal(after.size, before.size + 2);
  for (const [key, role] of before) assert.equal(after.get(key), role);
});

test('reorders parent and nested reading groups together and preserves verified marked and form scopes', async () => {
  const bytes = await makeReadingOrderFixture();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const input = inspectPreflightOrder(pdf, pdf.getPages());
  const [document, section] = input.groups;
  assert.deepEqual(document.members.map(({ role, page }) => [role, page]),
    [['Figure', 1], ['H1', 1], ['Figure', 1], ['Sect', 2]]);
  assert.equal(document.members[0].title, 'Earlier regional total');
  assert.deepEqual(section.members[1].places[0].marks, [{ mcid: 0, form: true, role: 'Figure' }]);
  assert.deepEqual(section.members[0].places[0].marks, [{ mcid: 0, form: false, role: 'Figure' }]);

  const changes = [
    { id: document.id, path: document.path, slots: [1, 2, 3, 0] },
    { id: section.id, path: section.path, slots: [2, 0, 1] },
  ];
  const output = await writePreflightObjectCopy(await openQpdf(qpdfWasm), bytes, (source, pages) => ({
    plans: [planReadingOrder(source, pages, changes)], counts: { order: changes.length },
  }));
  assert.deepEqual(output.counts, { order: 2 });
  const after = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const [ordered, nested] = inspectPreflightOrder(after, after.getPages()).groups;
  assert.deepEqual(ordered.members.map(({ role, page }) => [role, page]),
    [['H1', 1], ['Figure', 1], ['Sect', 2], ['Figure', 1]]);
  assert.equal(nested.path, '0/2');
  assert.deepEqual(nested.members.map(({ role, title }) => [role, title]),
    [['P', ''], ['Figure', 'Station P7'], ['Figure', '']]);
  assert.equal(after.getForm().getTextField('Route code').getText(), '00047');
  assert.deepEqual(after.getPage(0).getCropBox(), pdf.getPage(0).getCropBox());
});

test('rejects stale and duplicate tag slots and holds verified neighbours around an unsupported reading group', async () => {
  const pdf = await PDFDocument.load(await makeReadingOrderFixture(), { updateMetadata: false });
  const pages = pdf.getPages();
  const [document, section] = inspectPreflightOrder(pdf, pages).groups;
  assert.throws(() => planReadingOrder(pdf, pages, [{ id: document.id, path: '1', slots: [1, 2, 0, 3] }]), /matched/u);
  assert.throws(() => planReadingOrder(pdf, pages, [{ id: document.id, path: document.path, slots: [0, 0, 2, 3] }]), /matched/u);
  pdf.getPage(0).node.delete(PDFName.of('StructParents'));
  const inventory = inspectPreflightOrder(pdf, pages);
  assert.deepEqual(inventory.groups.map(({ id }) => id), [section.id]);
  assert.throws(() => planReadingOrder(pdf, pages, [{ id: document.id, path: document.path, slots: [1, 2, 0, 3] }]), /matched/u);
});

test('distinguishes a profile declaration from omitted, contradictory or unrelated XML properties', () => {
  const result = readPreflightXmp(sampleClaims());
  assert.equal(declaredProfile(result, 'archive').label, 'PDF/A-2b');
  assert.equal(declaredProfile(result, 'access').label, 'PDF/UA-1');
  assert.equal(result.title, 'Dispatch handover');
  assert.equal(declaredProfile(readPreflightXmp(sampleClaims('<ua:part>2</ua:part>')), 'access'), null);
  const misplaced = sampleClaims().replace('<ua:part>1</ua:part>', '<dc:custom><ua:part>1</ua:part></dc:custom>');
  assert.equal(declaredProfile(readPreflightXmp(misplaced), 'access'), null);
  for (const subject of ['rdf:about="#chart"', 'rdf:nodeID="chart"', 'rdf:ID="chart"']) {
    const resource = readPreflightXmp(sampleClaims().replace('rdf:about=""', subject));
    assert.equal(declaredProfile(resource, 'archive'), null, subject);
    assert.equal(declaredProfile(resource, 'access'), null, subject);
    assert.equal(resource.title, '', subject);
  }
  assert.throws(() => readPreflightXmp('<!DOCTYPE x><x/>'));
});

const transparencyRows = (facts, pages, profile) => buildPreflightFindings({
  facts, pages, profile: findPreflightProfile(profile),
}).filter(({ id }) => id === 'page-transparency-group' || id === 'paint-blend-mode');

test('reports PDF/A-1 page groups and active blend modes in the veraPDF test corpus', async () => {
  for (const [fixture, finding, rule] of [
    ['6-4-t02-fail-b', 'page-transparency-group', '3'],
    ['6-4-t04-fail-a', 'paint-blend-mode', '4'],
    ['6-4-t03-pass-a'],
    ['6-4-t03-pass-b'],
  ]) {
    const source = await readFile(new URL('fixtures/pdf-preflight/' + fixture + '.pdf', import.meta.url));
    const pdf = await PDFDocument.load(source, { updateMetadata: false, throwOnInvalidObject: true });
    const pages = pdf.getPages();
    const checked = pages.map((page, index) => ({ page: index + 1, ...inspectPreflightPage(page) }));
    const facts = { ...inspectPreflightDocument(pdf, pages), encrypted: false, structureAvailable: true };
    assert.equal(declaredProfile(facts.metadata, 'archive')?.id, 'a1b');
    for (const profile of ['a1a', 'a1b']) {
      const rows = transparencyRows(facts, checked, profile);
      assert.deepEqual(rows, finding ? [{ id: finding, state: 'problem', pages: [1], detail: undefined }] : [], fixture);
      if (finding) assert.ok(preflightReference(finding, findPreflightProfile(profile)).url.endsWith('#rule-64-' + rule));
    }
    for (const profile of ['a2b', 'a3b', 'ua1']) assert.deepEqual(transparencyRows(facts, checked, profile), [], fixture);
  }
});

test('attributes only observed PDF/A-1 transparency problems to the selected physical pages', async () => {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const name = PDFName.of;
  const rectangle = '5 5 20 20 re';
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = context.register(context.flateStream(rectangle + ' f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 144, 144],
  }));
  const image = context.register(context.stream(new Uint8Array([128]), {
    Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
  }));
  const resources = context.register(context.obj({
    ExtGState: { Mixed: { Type: 'ExtGState', BM: 'Multiply' }, Normal: { Type: 'ExtGState', BM: 'Normal' } },
    XObject: { Form1: form, Image1: image }, Font: { F1: font.ref },
  }));
  const rollover = context.register(context.flateStream('/Mixed gs ' + rectangle + ' f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 144, 144], Resources: resources,
  }));
  const content = [
    rectangle + ' S',
    'q /Mixed gs ' + rectangle + ' S Q',
    rectangle + ' S',
    'q /Mixed gs Q ' + rectangle + ' S',
    '/Mixed gs /Normal gs ' + rectangle + ' S',
    '/Mixed gs ' + rectangle + ' W n',
    'q /Mixed gs /Form1 Do Q',
    '/Mixed gs BT /F1 10 Tf 3 Tr (invisible) Tj ET',
    '/Mixed gs BT /F1 10 Tf (visible) Tj ET',
    'q /Mixed gs /Image1 Do Q',
  ];
  const group = context.obj({ S: 'Transparency', CS: 'DeviceGray' });
  for (const [index, operators] of content.entries()) {
    const page = pdf.addPage([144, 144]);
    page.node.set(name('Resources'), resources);
    page.node.set(name('Contents'), context.register(context.flateStream(operators)));
    if (index === 0) page.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Stamp', Rect: [5, 5, 25, 25], AP: { N: form, R: rollover },
    })));
    if (index === 2) page.node.set(name('Group'), group);
  }
  const opened = await PDFDocument.load(await pdf.save(), { updateMetadata: false, throwOnInvalidObject: true });
  const checked = opened.getPages().map((page, index) => ({ page: index + 1, ...inspectPreflightPage(page) }));
  const facts = { structureAvailable: true };
  const locations = (pages) => transparencyRows(facts, pages, 'a1b').map(({ id, pages: at }) => [id, at]);
  assert.deepEqual(locations(checked), [['page-transparency-group', [3]], ['paint-blend-mode', [2, 7, 9, 10]]]);
  assert.deepEqual(locations(checked.slice(2, 6)), [['page-transparency-group', [3]]]);
  assert.deepEqual(locations(checked.slice(3, 6)), []);
});

test('locates visible unembedded fonts without flagging unused and invisible OCR fonts', async () => {
  const pdf = await PDFDocument.load(await makePreflightFixture(), { updateMetadata: false });
  const pages = pdf.getPages();
  const checked = pages.map((page, index) => ({ ...inspectPreflightPage(page), page: index + 1 }));
  assert.deepEqual(checked[0].missingFonts, ['Helvetica']);
  assert.deepEqual(checked[1].missingFonts, ['Courier']);
  assert.ok(checked.every((page) => page.complete));
  const facts = { ...inspectPreflightDocument(pdf, pages), encrypted: false, structureAvailable: true };
  const onlySecond = buildPreflightFindings({ facts, pages: checked.slice(1), profile: findPreflightProfile('a2b') });
  assert.deepEqual(onlySecond.find((row) => row.id === 'fonts'), { id: 'fonts', state: 'problem', pages: [2], detail: 'Courier' });
  assert.equal(onlySecond.find((row) => row.id === 'declaration').state, 'ok');
  const locked = buildPreflightFindings({ facts: { encrypted: true }, pages: [], profile: findPreflightProfile('a2b') });
  assert.equal(locked.find((row) => row.id === 'encryption').state, 'problem');
  assert.equal(locked.find((row) => row.id === 'fonts').state, 'limited');
  const name = PDFName.of;
  const tree = pdf.catalog.get(name('StructTreeRoot'));
  const elements = pdf.context.lookup(tree).lookup(name('K'), PDFArray);
  for (const description of [{}, { ActualText: PDFString.of('') }, { Alt: PDFString.of('An example figure') }]) {
    elements.push(pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Figure', P: tree, Pg: pages[1].ref, ...description })));
  }
  const tagged = { ...inspectPreflightDocument(pdf, pages), encrypted: false, structureAvailable: true };
  const accessibility = buildPreflightFindings({ facts: tagged, pages: checked, profile: findPreflightProfile('ua1') });
  assert.deepEqual(accessibility.find((row) => row.id === 'figure-description'),
    { id: 'figure-description', state: 'problem', pages: [2], detail: 1 });
});

test('reads a real tagged page in its declared order and preserves view restrictions', async () => {
  const loader = getDocument({ data: await makePreflightFixture(), verbosity: 0 });
  try {
    const pdf = await loader.promise;
    const page = await pdf.getPage(1);
    const order = await readTaggedPage(page, true, new AbortController().signal);
    assert.ok(order.entries.length);
    const text = JSON.stringify(order);
    assert.match(text, /First heading in the declared order/);
    assert.match(text, /Second paragraph in the declared order/);
    assert.ok(text.indexOf('First heading') < text.indexOf('Second paragraph'));
    const restricted = await readTaggedPage(page, false, new AbortController().signal);
    assert.doesNotMatch(JSON.stringify(restricted), /First heading|Second paragraph/);
  } finally { await loader.destroy(); }
});

test('keeps nested artifact text out of ordered content and hides alternate descriptions on restricted sources', () => {
  const tree = { children: [{ role: 'Figure', alt: 'private diagram name', children: [{ type: 'content', id: 'one' }] }] };
  const content = [
    { type: 'beginMarkedContentProps', id: 'one' }, { str: 'Meaningful' },
    { type: 'beginMarkedContent', tag: 'Artifact' }, { str: 'Footer' }, { type: 'endMarkedContent' },
    { str: 'text' }, { type: 'endMarkedContent' },
  ];
  const collected = taggedPageOrder(tree, content);
  assert.equal(collected.entries[0].children[0].text, 'Meaningful text');
  assert.equal(taggedPageOrder(tree, undefined, false).entries[0].description, undefined);
});

test('matches direct, role-mapped and inherited-page figures to their native structure parents', async () => {
  const pdf = await PDFDocument.load(await makeFigureDescriptionFixture());
  const pages = pdf.getPages();
  const report = collectPreflightFigures(pdf, pages, { reviewPages: new Set([2]) });
  assert.equal(report.count, 2);
  assert.deepEqual(report.pages, [1, 2]);
  assert.deepEqual(report.records.map(({ page, missing, actualText, editable }) => [page, missing, actualText, editable]),
    [[2, false, true, false], [2, true, false, true]]);
  assert.deepEqual(report.records[1].marks, [{ form: true, mcid: 0 }]);
  const first = collectPreflightFigures(pdf, pages, { reviewPages: new Set([1]) }).records;
  assert.equal(first[0].role, 'TransitChart');
  assert.deepEqual(first[0].marks, [{ form: false, mcid: 1 }, { form: false, mcid: 2 }]);
  assert.deepEqual(first[1].bounds, [223, 384, 362, 486]);
  const remapped = pdf.catalog.lookup(PDFName.of('StructTreeRoot'));
  const parentArray = remapped.lookup(PDFName.of('ParentTree')).lookup(PDFName.of('Nums'), PDFArray).lookup(1, PDFArray);
  parentArray.set(1, parentArray.get(3));
  assert.equal(collectPreflightFigures(pdf, pages, { reviewPages: new Set([1]) }).records[0].editable, false);
});

test('writes selected native descriptions and keeps the replacement text, order, crop and live form', async () => {
  const bytes = await makeFigureDescriptionFixture();
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const { records } = collectPreflightFigures(source, source.getPages(), { reviewPages: new Set([1, 2]) });
  const description = '两根绿柱分别表示上午和下午的乘客数，下午更高。';
  const wanted = [{ kind: 'figure', id: records[0].id, before: '', description },
    { kind: 'figure', id: records[1].id, before: 'Earlier regional total', description: 'Regional total for the earlier period' }];
  const output = await writePreflightDescriptions(await openQpdf(qpdfWasm), bytes, wanted);
  assert.equal(output.status, 'ready');
  assert.deepEqual(output.counts, { figure: 2 });
  const result = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const after = collectPreflightFigures(result, result.getPages(), { reviewPages: new Set([1, 2]) });
  assert.equal(after.count, 1);
  assert.deepEqual(after.records.map(({ description }) => description), [description, wanted[1].description, 'Station P7', '']);
  assert.equal(result.getForm().getTextField('Route code').getText(), '00047');
  assert.deepEqual(result.getPage(0).getCropBox(), source.getPage(0).getCropBox());
  assert.equal(result.getPage(0).getRotation().angle, 90);
  const loader = getDocument({ data: new Uint8Array(output.bytes), verbosity: 0 });
  try {
    const reader = await loader.promise;
    const resultOrder = await readTaggedPage(await reader.getPage(1), true, new AbortController().signal);
    const text = JSON.stringify(resultOrder);
    assert.ok(text.indexOf('Transit report') < text.indexOf(description));
    assert.ok(text.indexOf(description) < text.indexOf(wanted[1].description));
    assert.match(text, new RegExp(description, 'u'));
  } finally { await loader.destroy(); }
  await assert.rejects(writePreflightDescriptions(null, bytes, [{ ...wanted[0], before: 'Earlier edit' }]), /matched safely/u);
  await assert.rejects(writePreflightDescriptions(null, bytes, [{ kind: 'figure', id: records[2].id, before: 'Station P7', description }]), /matched safely/u);
  source.context.register(source.context.obj({ Type: 'Sig', ByteRange: [0, 10, 20, 15] }));
  const signed = await source.save({ useObjectStreams: false });
  assert.deepEqual(await writePreflightDescriptions(null, signed, wanted), { status: 'signed' });
});

test('distinguishes shared field descriptions, linked tag alternatives, hidden and cropped placements', async () => {
  const pdf = await PDFDocument.load(await makeFieldDescriptionFixture(), { updateMetadata: false });
  const pages = pdf.getPages();
  const scope = new Set([1]);
  const first = collectPreflightFields(pdf, pages, { scope });
  assert.equal(first.count, 1);
  assert.deepEqual(first.pages, [1]);
  assert.equal(first.partial, false);
  assert.deepEqual(first.records.map(({ name }) => name), ['Dispatch.route']);
  assert.deepEqual(first.records[0].placements.map(({ page, widgetHint }) => [page, widgetHint]),
    [[1, 'Local placement prompt'], [2, 'Regional placement prompt']]);
  const all = collectPreflightFields(pdf, pages);
  assert.equal(all.count, 2);
  assert.deepEqual(all.pages, [1, 2]);
  assert.deepEqual(all.records.filter(({ missing }) => !missing).map(({ name, placements }) => [name, placements[0].description]),
    [['Dispatch.contact', 'Enter the contact number with leading zeros']]);
  const facts = { ...inspectPreflightDocument(pdf, pages, scope), structureAvailable: true };
  const inputs = { facts, pages: [{ page: 1, complete: true }] };
  assert.deepEqual(buildPreflightFindings({ ...inputs, profile: findPreflightProfile('ua1') }).find(({ id }) => id === 'field-descriptions'),
    { id: 'field-descriptions', state: 'problem', pages: [1], detail: 1 });
  assert.equal(buildPreflightFindings({ ...inputs, profile: findPreflightProfile('ua2') })
    .find(({ id }) => id.startsWith('field-label')).id, 'field-labels-ua2');
  assert.equal(collectPreflightFields(pdf, pages, { scope, review: false }).records.length, 0);
});

test('writes a field and figure together while preserving separate appearances and selected values', async () => {
  const bytes = await makeFieldDescriptionFixture();
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = source.getPages();
  const field = collectPreflightFields(source, pages).records.find(({ name }) => name === 'Dispatch.route');
  const figure = collectPreflightFigures(source, pages, { reviewPages: new Set([1]) }).records[0];
  const changes = [{ kind: 'field', id: field.id, before: '', description: '请选择配送方式。' },
    { kind: 'figure', id: figure.id, before: '', description: 'A chart of local transit volumes.' }];
  const output = await writePreflightDescriptions(await openQpdf(qpdfWasm), bytes, changes);
  assert.deepEqual(output.counts, { figure: 1, field: 1 });
  const pdf = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const report = collectPreflightFields(pdf, pdf.getPages());
  assert.equal(report.count, 1);
  const after = report.records.find(({ name }) => name === field.name);
  assert.equal(after.description, changes[0].description);
  assert.deepEqual(after.placements, field.placements);
  assert.equal(pdf.getForm().getRadioGroup('Dispatch.route').getSelected(), 'Local');
  assert.equal(pdf.getForm().getTextField('Dispatch.contact').getText(), '00189');
  assert.equal(collectPreflightFigures(pdf, pdf.getPages(), { reviewPages: new Set([1]) }).records[0].description, changes[1].description);
  const control = source.getForm().getRadioGroup(field.name).acroField.getWidgets()[0].dict;
  const widgetRef = source.context.getObjectRef(control).toString();
  await assert.rejects(writePreflightDescriptions(null, bytes, [{ ...changes[0], id: widgetRef }]), /matched safely/u);
});

test('repairs a compressed veraPDF field without changing its selected widget or individual prompts', async () => {
  const source = await readFile(new URL('./fixtures/pdf-preflight/7.18.1-t03-fail-d.pdf', import.meta.url));
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  const initial = collectPreflightFields(pdf, pdf.getPages());
  assert.equal(initial.count, 1);
  const [field] = initial.records;
  assert.deepEqual(field.placements.map(({ widgetHint, appearanceState }) => [widgetHint, appearanceState]),
    [['btn1', '/btn1'], ['btn2', '/Off']]);
  const description = 'Choose the button that matches your answer.';
  const delivered = await writePreflightDescriptions(await openQpdf(qpdfWasm), source,
    [{ kind: 'field', id: field.id, before: '', description }]);
  const written = await PDFDocument.load(delivered.bytes, { updateMetadata: false });
  const after = collectPreflightFields(written, written.getPages());
  assert.equal(after.count, 0);
  assert.equal(after.records[0].description, description);
  assert.deepEqual(after.records[0].placements, field.placements);
});

test('describes both coincident veraPDF controls and merges a shared field edit on the same object', async () => {
  const bytes = await readFile(new URL('./fixtures/pdf-preflight/8.10.2.3-t01-fail-a.pdf', import.meta.url));
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const initial = collectPreflightFields(source, source.getPages());
  assert.equal(initial.count, 0);
  assert.equal(initial.widgets.count, 2);
  const [first, second] = initial.widgets.records;
  assert.equal(first.name, second.name);
  assert.deepEqual(first.placements[0].bounds, second.placements[0].bounds);
  assert.deepEqual([first.position, second.position, first.bound, second.bound], [1, 2, true, false]);
  assert.notEqual(first.id, second.id);
  assert.equal(first.id, initial.records[0].id);
  const changes = [
    { kind: 'widget', id: first.id, before: '', description: '请填写联系人编号。' },
    { kind: 'widget', id: second.id, before: '', description: 'Confirm the contact reference.' },
    { kind: 'field', id: first.id, before: 'textbox', description: 'Contact reference' },
  ];
  const output = await writePreflightDescriptions(await openQpdf(qpdfWasm), bytes, changes);
  assert.deepEqual(output.counts, { field: 1, widget: 2 });
  const pdf = await PDFDocument.load(output.bytes, { updateMetadata: false });
  const saved = collectPreflightFields(pdf, pdf.getPages());
  assert.equal(pdf.context.header.toString(), source.context.header.toString());
  assert.equal(saved.records[0].description, changes[2].description);
  assert.equal(saved.widgets.count, 0);
  assert.deepEqual(saved.widgets.records.map(({ description, position, bound }) => [description, position, bound]),
    [[changes[0].description, 1, true], [changes[1].description, 2, false]]);
  assert.equal(saved.widgets.records[1].placements[0].widgetHint, 'textbox');
  await assert.rejects(writePreflightDescriptions(null, bytes, [changes[0], changes[0]]), /valid description/u);
  await assert.rejects(writePreflightDescriptions(null, bytes, [{ ...changes[0], before: 'Old source' }]), /matched safely/u);
});

test('requires a description for a labelled control with an action and leaves labelled or artifact controls intact', async () => {
  const bytes = await makeControlDescriptionFixture();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  const scope = new Set([1]);
  const facts = { ...inspectPreflightDocument(pdf, pages, scope, scope), structureAvailable: true };
  const widgets = facts.fieldReview.widgets;
  assert.equal(widgets.inScopeCount, 1);
  assert.deepEqual(widgets.pages, [1]);
  assert.equal(widgets.actionCount, 1);
  const [control] = widgets.records;
  assert.deepEqual([control.name, control.label, control.action, control.missing, control.editable],
    ['Dispatch.route', true, true, true, true]);
  const findings = buildPreflightFindings({ facts, pages: [], profile: findPreflightProfile('ua2') });
  assert.deepEqual(findings.find(({ id }) => id === 'widget-descriptions'),
    { id: 'widget-descriptions', state: 'problem', pages: [1], detail: { count: 1, actionCount: 1 } });
  const all = collectPreflightFields(pdf, pages).widgets.records;
  assert(!all.some(({ name }) => ['Decorative sample', 'Hidden reserve', 'Outside crop'].includes(name)));
  assert(all.some(({ name, label, missing, action }) => name === 'Dispatch.route' && label && !missing && !action));
  assert(all.some(({ name, label, missing }) => name === 'Dispatch.contact' && !label && missing));
  const updated = await writePreflightDescriptions(await openQpdf(qpdfWasm), bytes,
    [{ kind: 'widget', id: control.id, before: '', description: 'Select local service and go to the next page.' }]);
  const written = await PDFDocument.load(updated.bytes, { updateMetadata: false });
  const local = written.getForm().getRadioGroup('Dispatch.route').acroField.getWidgets()[0].dict;
  assert.equal(local.lookup(PDFName.of('AA')).lookup(PDFName.of('U')).lookup(PDFName.of('N')), PDFName.of('NextPage'));
  assert.equal(written.getForm().getRadioGroup('Dispatch.route').getSelected(), 'Local');
  assert.equal(collectPreflightFields(written, written.getPages(), { scope }).widgets.count, 0);
});
