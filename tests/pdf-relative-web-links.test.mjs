import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { joinConvertedPdfs, preparePageExtraction, preparePdfAssembly, scanPageAssemblySource,
  scanPageInsertionRelations, transferPageTags } from '../src/pdf/tagged-pages.js';
import { annotationEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { absoluteWebAddress, relativeWebBase, relativeWebLinksPdf, relativeWebPath } from './pdf-relative-web-links-fixture.mjs';

const name = PDFName.of;
const settings = { updateMetadata: false };
const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
test.after(() => engine.destroy());

const resolveWebAddress = (host) => new URL(relativeWebPath, relativeWebBase(host)).href;
const readPdf = (bytes) => PDFDocument.load(bytes, settings);
const catalogBase = (pdf) => tagValue(tagValue(pdf.catalog, 'URI'), 'Base')?.decodeText();

async function source(host, options = {}) {
  const bytes = await relativeWebLinksPdf({ host, ...options });
  const all = options.relativeOnly ? [1, 2] : [1, 2, 3];
  return { bytes, file: new File([bytes], host + '.pdf', { type: 'application/pdf' }),
    total: all.length, numbers: all, keepTags: !options.relativeOnly };
}

async function withDocument(bytes, act) {
  const doc = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  try { return await act(doc); }
  finally { await doc.close(); }
}

async function selectedSourceBytes(row) {
  if (row.numbers.length === row.total && row.numbers.every((number, index) => number === index + 1)) return row.bytes.slice();
  return withDocument(row.bytes, async (doc) => {
    const { pages } = await doc.pages.list();
    return doc.pages.extract(row.numbers.map((number) => pages[number - 1].ref));
  });
}

async function copyPages(doc, sources) {
  const ops = [];
  for (const row of sources) ops.push({ type: 'pages.insert', source: await selectedSourceBytes(row), position: 'end' });
  const result = await doc.apply({ ops });
  assert.equal(result.items.length, sources.length);
  return result;
}

async function placedSources(doc, result, sources) {
  const { pages } = await doc.pages.list();
  const offsets = new Map(pages.map(({ ref, index }) => [ref.objectNumber, index]));
  return sources.map(({ file, numbers, keepTags }, index) => {
    const { insertedPages } = result.items[index];
    assert.equal(insertedPages.length, numbers.length);
    const mapping = insertedPages.map(({ objectNumber }, offset) => ({ from: numbers[offset], to: offsets.get(objectNumber) }));
    assert.ok(mapping.every(({ to }) => Number.isInteger(to)));
    return { file, mapping, keepTags };
  });
}

async function combine(sources) {
  const seed = await PDFDocument.create(settings);
  seed.addPage();
  return withDocument(await seed.save(), async (doc) => {
    const { pages } = await doc.pages.list();
    const result = await copyPages(doc, sources);
    await doc.pages.delete([pages[0].ref]);
    const definitions = await placedSources(doc, result, sources);
    const native = await doc.download({ mode: 'rewrite' });
    return preparePdfAssembly(native, definitions, { bookmarkMode: 'group', keepOpening: true });
  });
}

async function insert(host, donors, body) {
  return withDocument(host.bytes, async (doc) => {
    const result = await copyPages(doc, donors);
    const definitions = await placedSources(doc, result, donors);
    const { links } = await scanPageInsertionRelations(donors.map((donor, index) => ({ ...donor, index })));
    const linked = new Set(links);
    const native = await doc.download({ mode: 'rewrite' });
    return body(doc, result, native, definitions.map((row, index) => ({ ...row, keepLinks: linked.has(index) })));
  });
}

function uriAnnotations(pdf, number) {
  return annotationEntries(pdf.getPage(number - 1)).flatMap(({ dict }) => {
    const action = tagValue(dict, 'A');
    if (tagValue(action, 'S') !== name('URI')) return [];
    const label = tagValue(dict, 'Contents').decodeText();
    const data = tagValue(action, 'URI').decodeText();
    const rect = tagValue(dict, 'Rect').asArray().map((value) => value.asNumber());
    const next = tagValue(tagValue(action, 'Next'), 'URI')?.decodeText();
    const additional = tagValue(tagValue(tagValue(dict, 'AA'), 'U'), 'URI')?.decodeText();
    return [{ label, data, rect, next, additional }];
  });
}

async function webLinks(bytes, pages) {
  checkRevisionStructure(qpdf, bytes);
  const parsed = await readPdf(bytes);
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const reopened = await loading.promise;
    const result = [];
    for (const number of pages) {
      const native = await (await reopened.getPage(number)).getAnnotations();
      for (const { label, data, rect } of uriAnnotations(parsed, number)) {
        const matches = native.filter((item) => item.subtype === 'Link' &&
          item.rect.every((coordinate, index) => coordinate === rect[index]));
        assert.equal(matches.length, 1);
        result.push([number, label, data, matches[0].url]);
      }
    }
    return result;
  } finally { await loading.destroy(); }
}

const relativeRow = (page, host, raw = resolveWebAddress(host)) => [page, 'Relative guide', raw, resolveWebAddress(host)];
const absoluteRow = (page) => [page, 'Absolute control', absoluteWebAddress, absoluteWebAddress];

async function bookmarked(host, paths, base = relativeWebBase(host)) {
  const pdf = await PDFDocument.create(settings);
  pdf.addPage();
  const { catalog, context } = pdf;
  const uri = value => PDFHexString.of(Buffer.from(value, 'ascii').toString('hex'));
  if (base) catalog.set(name('URI'), context.obj({ Base: uri(base) }));
  const root = context.nextRef();
  const refs = paths.map(() => context.nextRef());
  paths.forEach((path, i) => context.assign(refs[i], context.obj({
    Title: PDFHexString.fromText('Guide ' + (i + 1)), Parent: root, Prev: refs[i - 1], Next: refs[i + 1],
    A: { S: 'URI', URI: uri(path) },
  })));
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1), Count: refs.length }));
  catalog.set(name('Outlines'), root);
  const bytes = await pdf.save();
  return { bytes, file: new File([bytes], host + '.pdf'), total: 1, numbers: [1], keepTags: false };
}

async function outlineLinks(bytes) {
  checkRevisionStructure(qpdf, bytes);
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const entries = await (await loading.promise).getOutline() ?? [];
    return entries.flatMap(item => item.items.length ? item.items.map(child => child.url) : item.url);
  } finally { await loading.destroy(); }
}

test('keeps relative web bookmarks bound to each donor when assembling and extracting pages', async () => {
  const paths = [relativeWebPath, '?report=12', '#route', absoluteWebAddress];
  const hosts = ['incoming', 'delivery'];
  const rows = await Promise.all(hosts.map(host => bookmarked(host, paths)));
  const expected = host => paths.map(path => new URL(path, relativeWebBase(host)).href);
  for (const [index, row] of rows.entries()) {
    const { outline } = await scanPageAssemblySource(row.file);
    assert.deepEqual(outline.items.map(item => item.href), expected(hosts[index]));
  }
  const combined = await combine(rows);
  assert.deepEqual(await outlineLinks(combined.bytes), hosts.flatMap(expected));
  const joined = await joinConvertedPdfs(rows.map(row => row.file));
  assert.deepEqual(await outlineLinks(joined), hosts.flatMap(expected));
  const extracted = await preparePageExtraction(rows[0].bytes, { source: rows[0].file, indices: [1], keepTags: false, keepBookmarks: true });
  assert.deepEqual(await outlineLinks(extracted.bytes), expected(hosts[0]));
});

test('keeps absolute bookmark controls while leaving ambiguous or baseless relative links unresolved', async () => {
  const paths = ['//docs.example.invalid/manual', 'www.example.invalid/manual', 'note%0a.pdf', absoluteWebAddress];
  const local = await bookmarked('local', paths);
  const missing = await bookmarked('unknown', [relativeWebPath, absoluteWebAddress], null);
  const nonWeb = await bookmarked('files', [relativeWebPath, absoluteWebAddress], 'ftp://files.example.invalid/manual/');
  const combined = await combine([local, missing, nonWeb]);
  assert.deepEqual(await outlineLinks(combined.bytes), Array(3).fill(absoluteWebAddress));
});

test('copies bookmark URL punctuation without changing the PDF string or losing the next bookmark', async () => {
  const paths = Array.from({ length: 64 }, (_, index) =>
    absoluteWebAddress + '?part=' + index + ['(draft', 'ii)', 'v(2)', '%28'][index % 4]);
  paths.push(absoluteWebAddress);
  const row = await bookmarked('incoming', paths);
  assert.deepEqual(await outlineLinks(row.bytes), paths);
  const extracted = await preparePageExtraction(row.bytes, { source: row.file, indices: [1], keepTags: false, keepBookmarks: true });
  assert.deepEqual(await outlineLinks(extracted.bytes), paths);
});

test('combines relative links from their respective source bases and keeps the absolute link and form controls', async () => {
  const incoming = await source('incoming');
  const delivery = await source('delivery', { label: 'Appendix' });
  const result = await combine([incoming, delivery]);
  assert.deepEqual(await webLinks(result.bytes, [1, 4]), [
    relativeRow(1, 'incoming'), absoluteRow(1), relativeRow(4, 'delivery'), absoluteRow(4),
  ]);
  assert.equal(result.skippedLinks, 0);
  assert.equal(result.taggedPages, 6);
  const pdf = await readPdf(result.bytes);
  assert.deepEqual(pdf.getForm().getFields().map((field) => field.getText()), ['00041', '00073']);
});

test('binds two inserted donors without changing the host base and restores that host through native Undo', async () => {
  const incoming = await source('incoming');
  const delivery = await source('delivery', { label: 'Appendix' });
  const handoff = await source('handoff', { label: 'Correction' });
  await insert(incoming, [delivery, handoff], async (doc, change, native, definitions) => {
    const { bytes } = await transferPageTags(native, definitions);
    assert.equal(catalogBase(await readPdf(bytes)), relativeWebBase('incoming'));
    assert.deepEqual(await webLinks(bytes, [1, 4, 7]), [
      relativeRow(1, 'incoming', relativeWebPath), absoluteRow(1),
      relativeRow(4, 'delivery'), absoluteRow(4),
      relativeRow(7, 'handoff'), absoluteRow(7),
    ]);
    await withDocument(bytes, async (reopened) => {
      assert.equal((await reopened.pages.list()).pages.length, 9);
      assert.deepEqual(await webLinks(await reopened.download({ mode: 'rewrite' }), [1, 4, 7]), await webLinks(bytes, [1, 4, 7]));
    });
    await doc.apply({ undoOf: change.meta.opId });
    assert.equal((await doc.pages.list()).pages.length, 3);
    const restored = await doc.download({ mode: 'rewrite' });
    assert.equal(catalogBase(await readPdf(restored)), relativeWebBase('incoming'));
    const sourceBytes = new Uint8Array(await incoming.file.arrayBuffer());
    assert.ok(sourceBytes.every((byte, index) => byte === incoming.bytes[index]) && sourceBytes.length === incoming.bytes.length);
    assert.deepEqual(await webLinks(restored, [1]), [relativeRow(1, 'incoming', relativeWebPath), absoluteRow(1)]);
  });
});

test('finds a relative-only donor on selected pages and preserves its link despite disabled tag transfer', async () => {
  const incoming = await source('incoming');
  const delivery = await source('delivery', { relativeOnly: true });
  const selected = { ...delivery, numbers: [1], index: 7 };
  assert.deepEqual(await scanPageInsertionRelations([selected, { ...delivery, numbers: [2], index: 8 }]),
    { links: [7], formResets: [] });
  await insert(incoming, [selected], async (_doc, _change, native, definitions) => {
    const { bytes } = await transferPageTags(native, definitions);
    assert.deepEqual(await webLinks(bytes, [1, 4]), [
      relativeRow(1, 'incoming', relativeWebPath), absoluteRow(1), relativeRow(4, 'delivery'),
    ]);
  });
  await withDocument(delivery.bytes, async (doc) => {
    const { pages } = await doc.pages.list();
    const extracted = await doc.pages.extract([pages[0].ref]);
    const { bytes } = await preparePageExtraction(extracted, { source: delivery.file, indices: [1], keepTags: false, keepBookmarks: false });
    assert.equal(catalogBase(await readPdf(bytes)), relativeWebBase('delivery'));
    assert.deepEqual(await webLinks(bytes, [1]), [relativeRow(1, 'delivery', relativeWebPath)]);
  });
});

test('withholds cross-document copies whose changed relative targets cannot safely be verified', async (t) => {
  const host = await source('incoming');
  for (const [label, settings] of [
    ['primary URI chained to another action', { compound: 'next' }],
    ['wrapped address chained to another action', { compound: 'next', wrapped: ['Base', 'URI'] }],
    ['annotation with an additional action', { compound: 'additional' }],
    ['two indistinguishable annotation placements', { compound: 'ambiguous' }],
    ['relative reference under a non-web base', { base: 'ftp://files.example.invalid/fleet/2026/' }],
    ['relative reference under a base with credentials', { base: 'https://fixture:sample@docs.example.invalid/fleet/2026/' }],
  ]) await t.test(label, async () => {
    const donor = await source('delivery', { ...settings, relativeOnly: true });
    const expected = { name: 'CopiedWebLinksError', message: donor.file.name };
    await assert.rejects(combine([host, donor]), expected);
    await insert(host, [donor], async (doc, change, native, definitions) => {
      await assert.rejects(transferPageTags(native, definitions), expected);
      await doc.apply({ undoOf: change.meta.opId });
      assert.equal((await doc.pages.list()).pages.length, 3);
    });
  });
});

test('retains the literal and action chain when the host and donor have the same effective target', async () => {
  const incoming = await source('incoming');
  const delivery = await source('delivery', { base: relativeWebBase('incoming'), relativeOnly: true, compound: 'next' });
  await insert(incoming, [delivery], async (_doc, _change, native, definitions) => {
    const original = uriAnnotations(await readPdf(native), 4);
    assert.equal(original[0].next, absoluteWebAddress + '#next');
    const { bytes } = await transferPageTags(native, definitions);
    assert.deepEqual(uriAnnotations(await readPdf(bytes), 4), original);
    assert.deepEqual(await webLinks(bytes, [1, 4]), [
      relativeRow(1, 'incoming', relativeWebPath), absoluteRow(1), relativeRow(4, 'incoming', relativeWebPath),
    ]);
  });
});

test('keeps a donor link when native insertion normalizes wrapped hex strings', async () => {
  const host = await source('incoming');
  const donor = await source('delivery', { relativeOnly: true, wrapped: ['Base', 'URI', 'Contents'] });
  const combined = await combine([host, donor]);
  assert.deepEqual(await webLinks(combined.bytes, [4]), [relativeRow(4, 'delivery')]);
  await insert(host, [donor], async (_doc, _change, native, definitions) => {
    const inserted = await transferPageTags(native, definitions);
    assert.equal(catalogBase(await readPdf(inserted.bytes)), relativeWebBase('incoming'));
    assert.deepEqual(await webLinks(inserted.bytes, [4]), [relativeRow(4, 'delivery')]);
  });
});

test('keeps a valid URL containing a literal PDF string delimiter', async () => {
  const host = await source('incoming');
  const sourceDonor = await source('delivery', { relativeOnly: true });
  const pdf = await readPdf(sourceDonor.bytes);
  const [{ dict }] = annotationEntries(pdf.getPage(0));
  const literal = '../stages/board).pdf';
  tagValue(dict, 'A').set(name('URI'), PDFHexString.of(Buffer.from(literal, 'ascii').toString('hex')));
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  const donor = { ...sourceDonor, bytes, file: new File([bytes], sourceDonor.file.name, { type: 'application/pdf' }) };
  const address = new URL(literal, relativeWebBase('delivery')).href;

  assert.deepEqual(await webLinks(bytes, [1]), [[1, 'Relative guide', literal, address]]);
  const combined = await combine([host, donor]);
  assert.deepEqual(await webLinks(combined.bytes, [4]), [[4, 'Relative guide', address, address]]);
  await insert(host, [donor], async (_doc, _change, native, definitions) => {
    const inserted = await transferPageTags(native, definitions);
    assert.deepEqual(await webLinks(inserted.bytes, [4]), [[4, 'Relative guide', address, address]]);
  });
});
