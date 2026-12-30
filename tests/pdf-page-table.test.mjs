import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { affineBounds, composeAffine } from '../src/pdf/affine.js';
import { contentOperations, contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { resizePdfPages } from '../src/pdf/page-size-file.js';
import { defaultPageSize } from '../src/pdf/page-size-plan.js';
import { layoutTable } from '../src/pdf/edit/table-appearance.js';
import { workbookPdf } from '../src/pdf/edit/workbook-pdf.js';
import { pageTableTask } from '../src/pdf/edit/page-table-file.js';
import { placedTableTags, placedTableTree } from '../src/pdf/edit/page-table-tags.js';
import { finishRedaction } from '../src/pdf/edit/redaction-file.js';
import { pageTables } from '../src/pdf/edit/table-data.js';
import { tableSpec } from '../src/pdf/edit/table-spec.js';
import { writePdfTree } from '../src/pdf/pdf-object-graph.js';
import { preflightTableAttributes } from '../src/pdf/preflight-table-attributes.js';
import { cleanPdfPrivacy } from '../src/pdf/privacy.js';
import { pageTablePdf } from './pdf-page-table-fixture.mjs';

const draft = (value) => ({ rows: [['Reference', 'Count'], [value, '0042\nPosted']], header: true, color: '#e4f0e8', fontSize: 13 });
const task = (bytes, change) => pageTableTask(bytes, { pageIndex: 1, change });
const records = (pdf) => pageTables(pdf.getPage(1));
const frame = { x: 70, y: 80, width: 165, height: 270 };

test('edits a native table at its original layer while preserving an overlapping table, links and form values', async () => {
  const source = await pageTablePdf();
  const first = await task(source, { action: 'place', rect: frame, design: draft('Line one') });
  const second = await task(first.bytes, { action: 'place', rect: { ...frame, x: 108 }, design: draft('Line two') });
  const before = await PDFDocument.load(second.bytes);
  assert.equal(records(before).length, 2);
  const changed = await task(second.bytes, { action: 'edit', id: first.selected, design: draft('Corrected') });
  const pdf = await PDFDocument.load(changed.bytes);
  const rows = records(pdf);
  assert.deepEqual(rows.map(({ id }) => id), [first.selected, second.selected]);
  assert.equal(rows[0].spec.rows[1][0], 'Corrected');
  assert.equal(pdf.context.lookup(records(before)[0].formRef), undefined);
  assert.equal(pdf.getPage(1).node.Contents().size(), before.getPage(1).node.Contents().size());
  assert.equal(rows[1].formRef.objectNumber, records(before)[1].formRef.objectNumber);
  assert.deepEqual(rows[1].matrix, records(before)[1].matrix);
  assert.equal(pdf.getPage(1).getRotation().angle, 90);
  assert.deepEqual(pdf.getPage(1).getCropBox(), { x: 41, y: 62, width: 450, height: 600 });
  assert.equal(pdf.getForm().getTextField('Control number').getText(), '00042');
  assert.equal(pdf.getPage(1).node.Annots().size(), 1);
  const removed = await task(changed.bytes, { action: 'remove', id: first.selected });
  assert.deepEqual((await task(removed.bytes)).tables.map(({ id }) => id), [second.selected]);
  await assert.rejects(task(removed.bytes, { action: 'frame', id: first.selected, rect: frame }), /Select it again/);
});

test('keeps placed table frames in the actual drawing position after repeated paper fits', async () => {
  const original = await task(await pageTablePdf(), { action: 'place', rect: frame, design: draft('Station 0042') });
  const fit = (bytes, layout) => resizePdfPages(bytes, { pages: [2], layout });
  const first = await fit(original.bytes, { ...defaultPageSize, paper: 'letter', margin: 12 });
  assert.equal(first.status, 'ready');

  async function readPlacements(bytes) {
    const pdf = await PDFDocument.load(bytes);
    const page = pdf.getPage(1);
    const tables = records(pdf);
    const boxes = new Map(tables.map(({ key, box }) => [key.toString(), box]));
    const actual = new Map(), saved = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    for (const { value, operands } of contentOperations(contentText(pageContentStreams(page)))) {
      if (value === 'q') saved.push(matrix);
      else if (value === 'Q') matrix = saved.pop();
      else if (value === 'cm') matrix = composeAffine(matrix, operands.map(({ value }) => Number(value)));
      else if (value === 'Do' && boxes.has(operands[0].value)) {
        actual.set(operands[0].value, affineBounds(matrix, boxes.get(operands[0].value)));
      }
    }
    assert.deepEqual(tables.map(({ key, native }) => [key.toString(), native]), [...actual]);
    assert.equal(pdf.getForm().getTextField('Control number').getText(), '00042');
    return tables;
  }

  const [known] = await readPlacements(first.bytes);
  assert.equal(known.id, original.selected);
  const margin = { x: 12, y: 128, width: 112, height: 128 };
  const refused = await task(first.bytes, { action: 'frame', id: known.id, rect: margin });
  assert.deepEqual(refused, { status: 'outside-artwork' });
  assert.deepEqual((await readPlacements(first.bytes))[0].rect, known.rect);
  const companion = await task(first.bytes, { action: 'place', rect: margin, design: draft('Placed after first fit') });
  const [same, added] = await readPlacements(companion.bytes);
  assert.deepEqual(same.rect, known.rect);
  assert.equal(added.id, companion.selected);

  const second = await fit(companion.bytes, { ...defaultPageSize, paper: 'custom', unit: 'in', width: 11, height: 14, margin: 0.5 });
  assert.equal(second.status, 'ready');
  const [target, retained] = await readPlacements(second.bytes);
  const requested = { ...target.rect, x: target.rect.x + 12, y: target.rect.y - 17 };
  const moved = await task(second.bytes, { action: 'frame', id: target.id, rect: requested });
  const [position, control] = await readPlacements(moved.bytes);
  assert(Math.abs(position.rect.x - requested.x) < .001);
  assert(Math.abs(position.rect.y - requested.y) < .001);
  assert.deepEqual(control.rect, retained.rect);
  const edited = await task(moved.bytes, { action: 'edit', id: target.id, design: draft('Reopened 0165') });
  const [changed, untouched] = await readPlacements(edited.bytes);
  assert.equal(changed.spec.rows[1][0], 'Reopened 0165');
  assert.deepEqual(untouched.rect, retained.rect);
});

test('validates bounded table data while preserving literal values and in-cell line breaks', () => {
  const design = draft('=0042');
  design.rows[1][1] = '0042\r\nPosted';
  assert.deepEqual(tableSpec(design).rows[1], ['=0042', '0042\nPosted']);
  assert.equal(tableSpec({ ...design, rows: [['Label'], ['0042', 'Posted']] }), null);
  assert.equal(tableSpec(draft('a'.repeat(161))), null);
  assert.equal(tableSpec({ ...design, color: 'transparent' }), null);
});

test('uses local worksheet fonts, preserving existing choices and allowing distinct fonts in separate cells', async ({ mock }) => {
  const cjk = 'NotoSansCJKsc-Regular.otf', extended = 'NotoSans-Regular.ttf';
  const assets = new Map(await Promise.all([cjk, extended].map(async (name) => [name,
    await readFile(new URL('../public/engines/pdf-edit/' + name, import.meta.url))])));
  const base = 'https://table-fixture.test/';
  const requests = [];
  let unavailable;
  mock.method(globalThis, 'fetch', async (url) => {
    const name = new URL(url).pathname.split('/').at(-1);
    assert.equal(String(url), base + 'engines/pdf-edit/' + name);
    assert.ok(assets.has(name));
    requests.push(name);
    return name === unavailable ? new Response(null, { status: 404 }) : new Response(assets.get(name));
  });
  Object.defineProperty(globalThis, 'document', { value: { baseURI: base }, configurable: true });
  const signal = new AbortController().signal;
  const name = PDFName.of;
  async function fonts(...values) {
    const { blob, total } = await workbookPdf({ rows: [values], header: false }, signal);
    assert.equal(total, 1);
    const pdf = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
    const resources = pdf.getPage(0).node.Resources().lookup(name('Font'));
    return [...new Set(resources.values().map((ref) =>
      pdf.context.lookup(ref).lookup(name('BaseFont')).decodeText().replace(/-\d+$/u, '')))].sort();
  }
  try {
    assert.deepEqual(await fonts('0017', 'Cœur'), ['Helvetica']);
    assert.deepEqual(requests.splice(0), []);
    assert.deepEqual(await fonts('0017', '受領'), ['NotoSansCJKsc-Regular']);
    assert.deepEqual(requests.splice(0), [cjk]);

    unavailable = cjk;
    assert.deepEqual(await fonts('0017', 'Łódź', 'Şişli', 'Київ'), ['NotoSans-Regular']);
    assert.deepEqual(requests.splice(0), [extended]);
    unavailable = undefined;
    assert.deepEqual(await fonts('0017', 'Łódź', '受領'), ['NotoSans-Regular', 'NotoSansCJKsc-Regular']);
    assert.deepEqual(requests.splice(0), [extended, cjk]);
    await assert.rejects(fonts('Łódź 受領'), { message: 'A table cell needs more than one font.' });
    await assert.rejects(fonts('Łódź', '受領 🙂'), { message: 'The PDF font could not draw these table characters: 🙂' });

    requests.length = 0;
    const layout = await layoutTable(await PDFDocument.create(), draft('Łódź'), signal, base);
    assert.equal(layout.font.name, 'NotoSans-Regular');
    assert.deepEqual(requests.splice(0), [extended]);
    unavailable = extended;
    await assert.rejects(fonts('Łódź'), { message: 'The local worksheet font could not be loaded.' });
    assert.deepEqual(requests, [extended]);
  } finally { Reflect.deleteProperty(globalThis, 'document'); }
});

test('a tall worksheet cell changes pagination and font size only in its own group of columns', async () => {
  async function fontSizes(tallColumn) {
    const rows = Array.from({ length: 4 }, (_, row) => Array.from({ length: 10 }, (_, column) =>
      'W'.repeat(10) + (row === 1 && column === tallColumn ? '\n'.repeat(138) + 'end' : '')));
    const { blob } = await workbookPdf({ rows, orientation: 'portrait', header: true }, new AbortController().signal);
    const pdf = await PDFDocument.load(await blob.arrayBuffer());
    return pdf.getPages().map(page => [...contentOperations(contentText(pageContentStreams(page)))]
      .filter(op => op.value === 'Tf').map(op => Number(op.operands[1].value)));
  }

  const original = await fontSizes();
  assert.equal(original.length, 2);
  for (const column of [0, 9]) {
    const changed = await fontSizes(column);
    assert.equal(changed.length, 3);
    assert.deepEqual(changed.at(column === 0 ? -1 : 0), original.at(column === 0 ? -1 : 0));
    assert.ok(changed[column === 0 ? 0 : 1][0] < original[0][0]);
  }
});

test('keeps visible artwork while privacy removes application data and redaction discards affected grid values', async () => {
  const source = await pageTablePdf();
  const first = await task(source, { action: 'place', rect: frame, design: draft('Record to erase') });
  const second = await task(first.bytes, { action: 'place', rect: { ...frame, x: 270 }, design: draft('Keep editing this') });
  const hit = (await task(second.bytes)).tables[0].rect;
  const after = await finishRedaction(second.bytes, { changedPages: [1], changedRegions: { 1: [hit] } });
  assert.deepEqual((await task(after.bytes)).tables.map(({ id }) => id), [second.selected]);
  const fixed = await cleanPdfPrivacy(second.bytes, ['applicationData']);
  assert.equal(fixed.before.applicationData.count, 2);
  assert.equal(fixed.after.applicationData.count, 0);
  assert.deepEqual((await task(fixed.bytes)).tables, []);
});

test('keeps the surviving native header links and drops the deleted header from the grid and ID index', async ({ mock }) => {
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  const server = 'https://table-fixture.test/';
  mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), server + 'engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    return new Response(font);
  });
  const update = (bytes, change) => pageTableTask(bytes, { pageIndex: 1, change, base: server });
  const inspect = async (bytes) => {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const page = pdf.getPage(1);
    const [object] = pageTables(page);
    return { pdf, object, native: placedTableTags(placedTableTree(pdf), page, object.formRef, object.form.dict) };
  };
  const source = await pageTablePdf({ tagged: true });
  const design = { ...draft('00047'), headerColumn: true, rows: [['Label', 'Obsolete', 'Kept'], ['00047', '6', '12']] };
  const initial = await update(source, { action: 'place', rect: frame, design });
  const { pdf, native } = await inspect(initial.bytes);
  const name = PDFName.of;
  const [, former, kept] = native.rows[0].cells;
  const removedId = PDFHexString.fromText('obsolete-heading');
  const keptId = PDFHexString.fromText('surviving-heading');
  former.tag.set(name('ID'), removedId);
  kept.tag.set(name('ID'), keptId);
  native.root.set(name('IDTree'), writePdfTree(pdf.context, 'Names', [[removedId, former.ref], [keptId, kept.ref]]));
  const right = native.rows[1].cells[2];
  const attr = right.tag.lookup(name('A'));
  attr.push(pdf.context.obj({ O: 'Table', Headers: [removedId, keptId] }));
  const resealed = await pdf.save({ updateFieldAppearances: false });
  const next = await update(resealed, { action: 'edit', id: initial.selected,
    design: { ...design, rows: [['Label', 'Kept'], ['00052', '12']] },
    origins: { rowOrigins: [0, 1], columnOrigins: [0, 2] } });
  const changed = await inspect(next.bytes);
  const preservedData = changed.native.rows[1].cells[1];
  assert.equal(preservedData.ref, right.ref);
  assert.equal(changed.native.rows[0].cells[1].ref, kept.ref);
  assert.deepEqual(preflightTableAttributes(preservedData.tag).headers.map(({ label }) => label), ['surviving-heading']);
  assert.equal(changed.pdf.context.lookup(former.ref), undefined);
  const pairs = changed.native.root.lookup(name('IDTree')).lookup(name('Names')).asArray();
  assert.deepEqual(pairs.map((entry) => entry.toString()), [keptId.toString(), kept.ref.toString()]);
  assert.equal(changed.object.spec.rows[1][0], '00052');
});

test('reopens wrapped table design strings without accepting stale artwork', async () => {
  const table = await task(await pageTablePdf(), { action: 'place', rect: frame, design: draft('Keep  27') });
  const input = await PDFDocument.load(table.bytes);
  const [{ form }] = records(input);
  const name = PDFName.of;
  const info = form.dict.lookup(name('PieceInfo')).lookup(name('StrataTable'));
  const key = name('Private');
  const original = info.lookup(key);
  info.set(key, PDFHexString.of(original.asString().replace(/.{39}/gu, '$&\r\n\t')));
  const bytes = await input.save({ updateFieldAppearances: false });
  assert.deepEqual((await task(bytes)).tables.map(({ id }) => id), [table.selected]);
  const before = await PDFDocument.load(bytes);
  assert.equal(records(before)[0].spec.rows[1][0], 'Keep  27');
  const edited = await task(bytes, { action: 'edit', id: table.selected, design: draft('Changed 27') });
  assert.equal(records(await PDFDocument.load(edited.bytes))[0].spec.rows[1][0], 'Changed 27');

  const stale = { ...JSON.parse(original.decodeText()), artwork: '0'.repeat(64) };
  info.set(key, PDFHexString.fromText(JSON.stringify(stale)));
  assert.deepEqual(records(input), []);
});
