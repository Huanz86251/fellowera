import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readNativePageBookmarks, splitSourceBookmarks } from '../src/pdf/page-extract-outline.js';
import { inspectPdfContents, preparePdfContents } from '../src/pdf/pdf-contents-file.js';
import { contentsPrintLabels, defaultContentsOptions, selectContentsEntries } from '../src/pdf/pdf-contents-layout.js';
import { readPageLabelSections } from '../src/pdf/page-label-file.js';
import { formatPageLabel, pageLabelAt } from '../src/pdf/pdf-page-labels.js';
import { pdfTreePairs } from '../src/pdf/pdf-object-graph.js';
import { tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { contentsChineseTitle, longContentsTitle, pdfContentsFixture, pdfContentsFontFixture } from './pdf-contents-fixture.mjs';

const name = PDFName.of;
const asNumber = (value) => value.asNumber();
const label = (annotation) => tagValue(annotation, 'Contents')?.decodeText();
const firstBookmark = (pdf) => tagValue(tagValue(pdf.catalog, 'Outlines'), 'First');
function links(page) {
  return (page.node.Annots()?.asArray() ?? []).map((ref) => page.doc.context.lookup(ref))
    .filter((dict) => tagValue(dict, 'Subtype') === name('Link'));
}
async function prepare(file, draft, excluded = [], original) {
  const built = await preparePdfContents({ file, original,
    draft: { ...defaultContentsOptions, title: 'Maintenance contents', folio: 'Contents', untitled: 'Untitled bookmark', ...draft },
    excluded, signal: new AbortController().signal,
  });
  return built;
}

async function contentsTitleSource(title, { header = '1.7', catalog } = {}) {
  const pdf = await PDFDocument.load(await pdfContentsFixture(), { updateMetadata: false });
  firstBookmark(pdf).set(name('Title'), title);
  if (catalog) pdf.catalog.set(name('Version'), catalog);
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  bytes.set(new TextEncoder().encode('%PDF-' + header), 0);
  return new Blob([bytes]);
}

test('keeps groups with selected local children and retains choices across outline levels', async () => {
  const file = new Blob([await pdfContentsFixture({ count: 3 })]);
  const result = await inspectPdfContents(file);
  assert.equal(result.status, 'ready');
  assert.equal(result.canAddBookmark, true);
  assert.deepEqual(result.labels, ['Overview', 'Plan A', 'Appendix']);
  const blocked = result.entries.filter(({ availability }) => ['unresolved', 'external'].includes(availability));
  assert.deepEqual(blocked.map(({ title }) => title), ['Vendor website', 'Missing page reference']);
  const entry = result.entries.find(({ title }) => title === 'Pressure valve');
  const excluded = new Set([entry.id]);
  const top = selectContentsEntries(result.entries, 1, excluded);
  assert.deepEqual(top.map(({ title }) => title), ['Station overview', 'Archive appendix']);
  const all = selectContentsEntries(result.entries, 128, excluded);
  assert.ok(all.some(({ title, depth }) => title === 'Maintenance sections' && depth === 0));
  assert.ok(all.some(({ title, depth }) => title === 'Inspection checkpoint 03' && depth === 1));
  assert.ok(all.every(({ id }) => id !== entry.id));
});

test('renders multiple contents pages with precise named PDF destinations and nonoverlapping rows', async () => {
  const file = new Blob([await pdfContentsFixture({ count: 65 })]);
  const result = await prepare(file, { offset: 1 });
  const { bytes, inserted, total, linked } = result;
  assert.equal(linked, 69);
  assert.ok(inserted > 1);
  const pdf = await PDFDocument.load(bytes), pages = pdf.getPages();
  assert.equal(pages.length, total);
  const labels = readPageLabelSections(pdf, total);
  const pdfLabels = pages.map((_, index) => formatPageLabel(pageLabelAt(labels, index + 1), index + 1));
  assert.deepEqual(pdfLabels, ['Overview', ...Array.from({ length: inserted }, (_, i) => 'Contents ' + (i + 1)), 'Plan A', 'Appendix']);
  const generated = pages.slice(1, 1 + inserted).flatMap(links);
  assert.equal(generated.length, linked);
  const valve = generated.find((row) => label(row) === 'Pressure valve');
  const region = generated.find((row) => label(row) === longContentsTitle);
  const station = tagValue(valve, 'Dest').asArray();
  assert.deepEqual(station.slice(0, 2), [pages[1 + inserted].ref, name('XYZ')]);
  assert.deepEqual(station.slice(2).map(asNumber), [186, 329, 1.5]);
  const archive = tagValue(region, 'Dest').asArray();
  assert.deepEqual(archive.slice(0, 2), [pages.at(-1).ref, name('FitR')]);
  assert.deepEqual(archive.slice(2).map(asNumber), [51, 96, 295, 385]);
  assert.ok(tagValue(region, 'QuadPoints').size() > 8);
  const keepZoom = tagValue(generated.find((row) => label(row) === 'Inspection checkpoint 01'), 'Dest').asArray();
  assert.equal(keepZoom[2], PDFNull);
  assert.equal(keepZoom[4], PDFNull);
  assert.equal(pdf.getForm().getTextField('Retained ID').getText(), 'G-007');
  assert.equal(pages[1 + inserted].getRotation().angle, 90);
  assert.deepEqual(pages[1 + inserted].getCropBox(), { x: 40, y: 64, width: 510, height: 580 });
  const outline = tagValue(pdf.catalog, 'Outlines');
  const first = tagValue(outline, 'First');
  assert.equal(tagValue(first, 'Title').decodeText(), 'Maintenance contents');
  assert.equal(tagValue(first, 'Dest').get(0), pages[1].ref);
  assert.equal(tagValue(tagValue(first, 'Next'), 'Prev'), first);
  for (const page of pages.slice(1, 1 + inserted)) {
    const areas = links(page).map((link) => tagValue(link, 'Rect').asArray().map(asNumber));
    assert.ok(areas.every(([x1, y1, x2, y2], i) => x1 < x2 && y1 < y2 && (i === 0 || areas[i - 1][1] > y2)));
  }
});

test('draws upright contents on the full selected sheet inside a cropped and rotated page tree', async () => {
  const original = await pdfContentsFixture({ count: 42, inherited: true });
  const geometry = (page) => [page.getRotation().angle, page.getMediaBox(), page.getCropBox()];
  const retained = (await PDFDocument.load(original)).getPages().map(geometry);
  const sizes = { letter: [612, 792], a4: [595.28, 841.89], match: [520, 450] };
  for (const [paper, [width, height]] of Object.entries(sizes)) {
    const { bytes, linked, inserted } = await prepare(new Blob([original]), { offset: 1, paper });
    const pages = (await PDFDocument.load(bytes)).getPages();
    const created = pages.splice(1, inserted);
    assert.ok(inserted > 1);
    assert.equal(linked, 46);
    assert.equal(created.flatMap(links).length, linked);
    const box = { x: 0, y: 0, width, height };
    for (const page of created) assert.deepEqual(geometry(page), [0, box, box], paper);
    assert.deepEqual(pages.map(geometry), retained, paper);
  }
});

test('inserts the generated part in tagged reading order and binds marked text and native links', async () => {
  const file = new Blob([await pdfContentsFixture({ tagged: true, count: 2 })]);
  const result = await prepare(file, { offset: 1, bookmark: false, numbers: 'physical', paper: 'letter' });
  const pdf = await PDFDocument.load(result.bytes), [originalFirst, created] = pdf.getPages();
  const root = tagValue(pdf.catalog, 'StructTreeRoot'), doc = tagValue(root, 'K'), parts = tagEntries(doc, 'K');
  assert.equal(parts.length, 4);
  assert.equal(tagValue(pdf.context.lookup(parts[1]), 'S'), name('Part'));
  assert.equal(tagValue(pdf.context.lookup(parts[0]), 'S'), name('Sect'));
  const parentMap = new Map(pdfTreePairs(tagValue(root, 'ParentTree'), 'Nums', 100).map(([key, value]) => [asNumber(key), value]));
  assert.equal(tagValue(originalFirst.node, 'StructParents').asNumber(), 0);
  assert.ok(pdf.context.lookup(parentMap.get(0)) instanceof PDFArray);
  const newIndex = tagValue(created.node, 'StructParents').asNumber();
  const parentArray = pdf.context.lookup(parentMap.get(newIndex));
  assert.equal(tagValue(parentArray.lookup(0), 'S'), name('H'));
  assert.equal(tagValue(created.node, 'Tabs'), name('S'));
  for (const dict of links(created)) {
    const parent = pdf.context.lookup(parentMap.get(tagValue(dict, 'StructParent').asNumber()));
    assert.equal(tagValue(parent, 'S'), name('Link'));
    const [mark, object] = tagEntries(parent, 'K');
    assert.equal(tagValue(mark, 'Type'), name('MCR'));
    assert.equal(tagValue(object, 'Type'), name('OBJR'));
    assert.equal(tagValue(object, 'Obj'), dict);
    assert.equal(parentArray.lookup(tagValue(mark, 'MCID').asNumber()), parent);
    assert.equal(tagValue(tagValue(parent, 'P'), 'S'), name('Reference'));
  }
  const operations = tagEntries(created.node, 'Contents').map((item) => pdf.context.lookup(item))
    .filter((stream) => stream.dict instanceof PDFDict).map((stream) => new TextDecoder().decode(decodePDFRawStream(stream).decode())).join('\n');
  assert.match(operations, /\/H\s+<<[\s\S]*?\/MCID 0[\s\S]*?BDC/u);
  assert.match(operations, /\/Artifact BMC/u);
});

test('reads PDF 2.0 UTF-8 bookmark titles in review and draws exact accessible link names', async () => {
  const chapter = 'Café après révision';
  const utf8 = Buffer.from('\uFEFF' + chapter);
  const hex = PDFHexString.of(utf8.toString('hex').match(/../gu).join(' \n'));
  const literal = PDFString.of(Array.from(utf8, (byte) => '\\' + byte.toString(8).padStart(3, '0')).join(''));
  const inputs = [
    await contentsTitleSource(hex, { catalog: name('2.0') }),
    await contentsTitleSource(literal, { header: '2.0', catalog: name('1.7') }),
  ];
  for (const [index, file] of inputs.entries()) {
    const review = await inspectPdfContents(file);
    assert.equal(review.entries[0].title, chapter);
    const before = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
    assert.deepEqual(splitSourceBookmarks(before).bookmarks[0], { title: chapter, pageNumber: 1 });
    const result = await prepare(file, { offset: 1 });
    const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const firstLink = links(pdf.getPage(1))[0];
    assert.equal(label(firstLink), chapter);
    assert.equal(tagValue(firstLink, 'Dest').get(0), pdf.getPage(0).ref);
    const original = tagValue(firstBookmark(pdf), 'Next');
    assert.equal(tagValue(original, 'Title').asString(), [hex, literal][index].asString());
    const vendor = readNativePageBookmarks(pdf).find(({ title }) => title === 'Vendor website');
    assert.equal(vendor.href, 'https://example.invalid/reference');
    assert.equal(vendor.availability, 'external');
  }
});

test('keeps legacy bookmark encodings and the malformed UTF-8 fallback', async () => {
  const chapter = 'Café';
  const bom = PDFHexString.of('efbbbf436166c3a9');
  for (const [input, expected] of [
    [await contentsTitleSource(PDFString.of(chapter)), chapter],
    [await contentsTitleSource(PDFHexString.fromText(chapter)), chapter],
    [await contentsTitleSource(bom), 'ï»¿CafÃ©'],
    [await contentsTitleSource(bom, { catalog: PDFString.of('2.0') }), 'ï»¿CafÃ©'],
    [await contentsTitleSource(PDFHexString.of('efbbbfc328'), { header: '2.0' }), 'ï»¿Ã('],
  ]) assert.equal((await inspectPdfContents(input)).entries[0].title, expected);
});

const fontsBase = 'https://contents-fonts.example/';
const regular = 'NotoSans-Regular.ttf', cjk = 'NotoSansCJKsc-Regular.otf';
async function contentsLabels(locale) {
  const read = locale === 'en' || locale === 'zh' ? {} :
    JSON.parse(await readFile(new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')).messages;
  return contentsPrintLabels(locale, (zh, en) => read[en] ?? (locale === 'zh' ? zh : en));
}

async function withContentsFontAssets(run) {
  const previous = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, { signal }) => {
    signal.throwIfAborted();
    const name = String(url).replace(fontsBase + 'engines/pdf-edit/', '');
    assert.ok([regular, cjk].includes(name), String(url));
    requests.push(name);
    return new Response(await readFile(new URL('../public/engines/pdf-edit/' + name, import.meta.url)));
  };
  try { return await run(requests); }
  finally { globalThis.fetch = previous; }
}

async function drawContentsFixture(bytes, draft) {
  return preparePdfContents({ file: new Blob([bytes]), draft: { ...defaultContentsOptions, ...draft },
    excluded: [], base: fontsBase, signal: new AbortController().signal });
}

async function firstPageText(bytes) {
  const standardFontDataUrl = fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));
  const loader = getDocument({ data: bytes.slice(), standardFontDataUrl, verbosity: 0 });
  try {
    const page = await (await loader.promise).getPage(1);
    return (await page.getTextContent()).items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ');
  } finally { await loader.destroy(); }
}

test('lazily embeds selectable Turkish, Polish and Ukrainian contents defaults without changing the cold font paths', async () => {
  await withContentsFontAssets(async (requests) => {
    const cases = [
      { locale: 'en', files: [] },
      { locale: 'de', files: [] },
      { locale: 'zh', files: [cjk] },
      { locale: 'tr', title: 'İş güvenliği ve çağrı', files: [regular] },
      { locale: 'pl', title: 'Łódź i ścieżka bezpieczeństwa', files: [regular] },
      { locale: 'uk', title: 'Звіт про під’їзд і ґрунт', files: [regular] },
    ];
    for (const { locale, title, files } of cases) {
      const current = await contentsLabels(locale);
      const source = await pdfContentsFontFixture({ title, chinese: locale === 'zh' });
      const result = await drawContentsFixture(source, current);
      assert.equal(result.status, 'ready', locale);
      assert.deepEqual(requests.splice(0), files, locale);
      const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
      assert.equal(tagValue(firstBookmark(pdf), 'Title').decodeText(), current.title);
      const native = links(pdf.getPage(0));
      assert.equal(label(native[0]), current.untitled);
      assert.equal(tagValue(native[0], 'Dest').get(0), pdf.getPage(1).ref);
      const original = native.find((link) => label(link) ===
        (title ?? (locale === 'zh' ? contentsChineseTitle : 'Pressure valve')));
      assert.deepEqual(tagValue(original, 'Dest').asArray(), [
        pdf.getPage(2).ref, name('XYZ'), PDFNumber.of(186), PDFNumber.of(329), PDFNumber.of(1.5),
      ]);
      assert.equal(pdf.getForm().getTextField('Retained ID').getText(), 'G-007');
      const drawn = await firstPageText(result.bytes);
      for (const text of [current.title, current.folio + ' 1 / 1', current.untitled, title ?? label(original)]) {
        assert.ok(drawn.includes(text), locale + ' ' + text);
      }
      if (title) assert.notEqual(current.title, 'Table of contents', locale);
    }
  });
});

test('uses two fonts across separate Polish and CJK contents strings while guarding unsupported mixed rows', async () => {
  await withContentsFontAssets(async (requests) => {
    const polish = await contentsLabels('pl');
    const source = await pdfContentsFontFixture({ title: 'Ścieżka pomiarowa', chinese: true });
    const result = await drawContentsFixture(source, { ...polish, numbers: 'physical' });
    assert.equal(result.status, 'ready');
    assert.deepEqual(requests.splice(0), [regular, cjk]);
    const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const page = pdf.getPage(0);
    const resources = page.node.Resources().lookup(name('Font'));
    assert.equal(resources.keys().length, 2);
    const native = links(page);
    const chinese = native.find((link) => label(link) === contentsChineseTitle);
    assert.deepEqual(tagValue(chinese, 'Dest').asArray(), [
      pdf.getPage(2).ref, name('XYZ'), PDFNumber.of(186), PDFNumber.of(329), PDFNumber.of(1.5),
    ]);
    const drawn = await firstPageText(result.bytes);
    for (const text of [polish.title, polish.folio + ' 1 / 1', contentsChineseTitle, 'Ścieżka pomiarowa']) {
      assert.ok(drawn.includes(text), text);
    }
    const inseparable = await pdfContentsFontFixture({ title: 'Ścieżka 工程' });
    await assert.rejects(drawContentsFixture(inseparable, polish), /needs more than one font/u);
    assert.deepEqual(requests.splice(0), [regular, cjk]);
    const arabic = await contentsLabels('ar');
    assert.equal(arabic.title, 'Table of contents');
    const rtl = await pdfContentsFontFixture({ title: 'جدول المحتويات 42 / 15' });
    await assert.rejects(drawContentsFixture(rtl, polish), /could not draw these contents characters: ج/u);
    assert.deepEqual(requests.splice(0), [regular, cjk]);
    await assert.rejects(drawContentsFixture(rtl, arabic), /could not draw these contents characters/u);
    assert.deepEqual(requests, [cjk]);
  });
});

test('preserves a title-specific font diagnostic without blaming the title for an unrelated bookmark', async () => {
  await withContentsFontAssets(async () => {
    const arabic = await contentsLabels('ar');
    const input = await pdfContentsFixture();
    await assert.rejects(drawContentsFixture(input, { ...arabic, title: 'فهرس المراجعة 42 / 15' }), {
      name: 'PdfContentsTitleFontError', message: /could not draw these contents characters: ف/u,
    });
    const unresolved = await pdfContentsFontFixture({ title: 'العنوان 42 / 15' });
    await assert.rejects(drawContentsFixture(unresolved, arabic), (issue) =>
      issue.name !== 'PdfContentsTitleFontError' && /could not draw these contents characters: ا/u.test(issue.message));
    const mixed = await contentsLabels('pl');
    await assert.rejects(drawContentsFixture(unresolved, { ...mixed, title: 'Ścieżka 工程' }), {
      name: 'PdfContentsTitleFontError', message: 'A contents title or page label needs more than one font.',
    });
  });
});

test('leaves protected files available and gives a bounded empty review for a PDF without bookmarks', async () => {
  const source = new Blob([await readFile(new URL('./fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url))]);
  assert.equal((await inspectPdfContents(source)).status, 'signed');
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const empty = new Blob([await pdf.save()]);
  assert.equal((await inspectPdfContents(empty)).entries.length, 0);
  await assert.rejects(() => prepare(empty, {}), /Select at least one bookmark/u);
  assert.equal((await prepare(empty, {}, [], source)).status, 'signed');
});
