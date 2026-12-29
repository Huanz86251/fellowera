import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fitPageGroups, PageSizeLimitError, splitAfterPages, splitByBookmarks, splitByPageCount, splitSizeLimit } from '../src/pdf/edit/page-split.js';
import { pdfVersion } from '../src/pdf/rewritable-pdf.js';
import { prepareProtectedLayerSource } from '../src/pdf/protected-extract-layers.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { openPageExtractionSource, preparePageExtraction, prepareProtectedPageExtraction, readSplitBookmarks } from '../src/pdf/tagged-pages.js';
import { annotationEntries, tagEntries, taggedPageObjects, tagValue } from '../src/pdf/tagged-page-objects.js';
import { linkedChaptersPdf, splitChaptersPdf } from './pdf-page-extract-fixture.mjs';
import { layeredExtractionPdf } from './pdf-page-extract-layer-fixture.mjs';
import { protectedLayeredExtractionPdf, protectedLayerExtractionPassword } from './pdf-protected-extract-layer-fixture.mjs';
import { splitSizeBoundaryLimit, splitSizeBoundaryPdf } from './pdf-split-size-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;

async function copiedPages(source, indices) {
  const original = await PDFDocument.load(source, { updateMetadata: false });
  const copy = await PDFDocument.create();
  const pages = await copy.copyPages(original, indices.map((page) => page - 1));
  for (const page of pages) {
    copy.addPage(page);
    // The native extractor binds retained widgets to the copied page.
    for (const { dict } of annotationEntries(page)) if (dict.has(name('P'))) dict.set(name('P'), page.ref);
  }
  return copy;
}

test('projects standalone tags onto selected pages and keeps document language and effective version', async () => {
  const original = await taggedPagesPdf('Source', { pageCount: 3, language: 'zh-TW' });
  original.set(new TextEncoder().encode('%PDF-2.0'));
  const indices = [3, 1];
  const copy = await copiedPages(original, indices);
  const result = await preparePageExtraction(await copy.save(), { source: new Blob([original]), indices, keepTags: true, keepBookmarks: true });
  assert.equal(result.taggedPages, 2);
  const pdf = await PDFDocument.load(result.bytes);
  assert.equal(pdfVersion(pdf), 2);
  assert.equal(tagValue(pdf.catalog, 'Lang').decodeText(), 'zh-TW');
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  const part = tagValue(tagValue(root, 'K'), 'K').lookup(0);
  const [third, first] = tagEntries(part, 'K').map((raw) => pdf.context.lookup(raw));
  assert.equal(tagValue(tagValue(third, 'K').lookup(0), 'ID').decodeText(), 'heading-3');
  assert.equal(tagValue(tagValue(first, 'K').lookup(0), 'ID').decodeText(), 'heading-1');
  assert.equal(tagValue(tagValue(third, 'K').lookup(2), 'Alt').decodeText(), '图形说明');
  assert.equal(tagValue(pdf.getPage(0).node, 'Tabs'), name('S'));
  const ids = tagValue(tagValue(root, 'IDTree'), 'Names').asArray().filter((_, index) => index % 2 === 0);
  assert.deepEqual(ids.map((value) => value.decodeText()), ['heading-1', 'heading-3']);
});

test('pages-only extraction clears orphaned structure and outline while keeping native links and the effective version', async () => {
  const original = await taggedPagesPdf('Source');
  original.set(new TextEncoder().encode('%PDF-2.0'));
  const indices = [2];
  const copy = await copiedPages(original, indices);
  const { context, catalog } = copy;
  catalog.set(name('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot' })));
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  catalog.set(name('Outlines'), context.register(context.obj({ Type: 'Outlines' })));
  const result = await preparePageExtraction(await copy.save(), { source: new Blob([original]), indices, keepTags: false, keepBookmarks: false });
  const pdf = await PDFDocument.load(result.bytes);
  assert.equal(pdfVersion(pdf), 2);
  assert.equal(result.taggedPages, 0);
  for (const key of ['StructTreeRoot', 'MarkInfo', 'Outlines', 'PageLabels']) assert.equal(pdf.catalog.has(name(key)), false);
  for (const object of taggedPageObjects(pdf.getPage(0))) {
    for (const key of ['StructParent', 'StructParents']) assert.equal(object.has(name(key)), false);
  }
  const page = pdf.getPage(0);
  assert.equal(page.node.has(name('Tabs')), false);
  assert.equal(tagValue(tagValue(page.node.Annots().lookup(0), 'A'), 'URI').decodeText(), 'https://example.com/handbook');
});

test('keeps the source HTTP URI base for relative links on standalone extracted pages', async (t) => {
  const relative = '../checklists/harbor.pdf#page=2';
  const absolute = 'https://example.net/policy';
  const httpBase = 'https://docs.example.org/fleet/2026/';
  for (const [label, base, action, target, selected = 2] of [
    ['supported base', httpBase, relative, 'https://docs.example.org/fleet/checklists/harbor.pdf#page=2'],
    ['fragment reference', httpBase, '#arrival', httpBase + '#arrival'],
    ['empty base', '', relative],
    ['unsupported base', 'ftp://example.org/fleet/2026/', relative],
    ['only absolute links on the selected page', httpBase, relative, undefined, 1],
  ]) await t.test(label, async () => {
    const source = await PDFDocument.create();
    const { context, catalog } = source;
    catalog.set(name('URI'), context.register(context.obj({ Base: PDFString.of(base) })));
    for (const actions of [[absolute], [action, absolute]]) {
      const page = source.addPage();
      page.node.set(name('Annots'), context.obj(actions.map((uri, index) => context.register(context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [20, 20 + index * 30, 160, 45 + index * 30],
        A: { S: 'URI', URI: PDFString.of(uri) },
      })))));
    }
    const original = await source.save();
    const indices = [selected];
    const native = await copiedPages(original, indices);
    const result = await preparePageExtraction(await native.save(), {
      source: new Blob([original]), indices, keepTags: false, keepBookmarks: false,
    });
    const reopened = await PDFDocument.load(result.bytes);
    assert.equal(tagValue(tagValue(reopened.catalog, 'URI'), 'Base')?.decodeText(), target ? base : undefined);
    const task = getDocument({ data: new Uint8Array(result.bytes) });
    try {
      const output = await task.promise;
      assert.equal(output.numPages, 1);
      const links = await (await output.getPage(1)).getAnnotations();
      const expected = selected === 2 ? [[target, action], [absolute, absolute]] : [[absolute, absolute]];
      assert.deepEqual(links.map(({ url, unsafeUrl }) => [url, unsafeUrl]), expected);
    } finally { await task.destroy(); }
  });
});

test('remaps explicit, name and string destinations in links and bookmarks and removes omitted page targets', async () => {
  const original = await linkedChaptersPdf();
  const indices = [5, 2, 1];
  const copy = await copiedPages(original, indices);
  const result = await preparePageExtraction(await copy.save(), { source: new Blob([original]), indices, keepTags: false, keepBookmarks: true });
  assert.equal(result.skippedLinks, 1);
  const pdf = await PDFDocument.load(result.bytes);
  const links = new Map(annotationEntries(pdf.getPage(0)).map(({ dict }) => [tagValue(dict, 'Contents')?.decodeText(), dict]));
  const direct = tagValue(links.get('Retained direct link'), 'Dest');
  assert.equal(direct.get(0), pdf.getPage(2).ref);
  assert.equal(direct.get(1), name('FitH'));
  assert.equal(direct.get(2).asNumber(), 410);
  for (const label of ['Retained named link', 'Retained named action']) {
    const target = tagValue(links.get(label), 'Dest');
    assert.equal(target.get(0), pdf.getPage(1).ref);
    assert.equal(target.get(1), name('XYZ'));
    assert.deepEqual(target.asArray().slice(2).map((number) => number.asNumber()), [40, 200, 2]);
  }
  const legacy = tagValue(links.get('Retained legacy named link'), 'Dest');
  assert.equal(legacy.get(0), pdf.getPage(2).ref);
  assert.equal(legacy.get(1), name('Fit'));
  assert.equal(tagValue(links.get('Omitted direct page'), 'Dest'), undefined);
  assert.equal(tagValue(tagValue(links.get('Safe external link'), 'A'), 'URI').decodeText(), 'https://example.com/guide');
  const outline = tagValue(pdf.catalog, 'Outlines');
  const guide = tagValue(outline, 'First');
  const modernBookmark = tagValue(guide, 'First');
  const legacyBookmark = tagValue(outline, 'Last');
  assert.equal(tagValue(modernBookmark, 'Dest').get(0), pdf.getPage(1).ref);
  assert.equal(tagValue(legacyBookmark, 'Dest').get(0), pdf.getPage(2).ref);
  assert.equal(tagValue(legacyBookmark, 'Title').decodeText(), 'Legacy checks');
  assert.equal(result.bookmarks, 5);
  const livePages = pdf.context.enumerateIndirectObjects().filter(([, object]) => tagValue(object, 'Type') === name('Page'));
  assert.equal(livePages.length, 3);
});

test('matches spaced hexadecimal destination bytes without folding case or merging legacy names', async () => {
  const source = await PDFDocument.create();
  const { context, catalog } = source;
  const [index, removed, kept] = [1, 2, 3].map(() => source.addPage([300, 420]));
  const target = context.register(context.obj({ D: [kept.ref, 'Fit'] }));
  catalog.set(name('Names'), context.obj({ Dests: { Names: [
    PDFString.of('dock A'), target,
    PDFString.of('dockA'), [removed.ref, 'Fit'],
    PDFHexString.of('6d\t6 1\r\n7'), target, // "map" with an implicit final zero nibble.
  ] } }));
  catalog.set(name('Dests'), context.obj({ dockA: [index.ref, 'Fit'] }));
  const dock = PDFHexString.of('64 6f\n63 6b 20 41');
  const root = context.nextRef();
  const item = context.register(context.obj({ Parent: root, Title: PDFString.of('Dispatch'), Dest: dock }));
  context.assign(root, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  catalog.set(name('Outlines'), root);
  const links = [
    { Dest: dock }, { A: { S: 'GoTo', D: PDFString.of('map') } }, { Dest: name('dockA') },
    { Dest: PDFString.of('dockA') }, { Dest: PDFString.of('Dock A') },
  ];
  for (const [i, link] of links.entries()) index.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [20, i * 40, 130, i * 40 + 20], ...link,
  })));
  const bytes = await source.save();
  const original = new Blob([bytes]);
  assert.deepEqual((await readSplitBookmarks(original)).bookmarks, [{ title: 'Dispatch', pageNumber: 3 }]);
  const indices = [3, 1];
  const copy = await copiedPages(bytes, indices);
  const result = await preparePageExtraction(await copy.save(), { source: original, indices, keepTags: false, keepBookmarks: true });
  assert.equal(result.skippedLinks, 2);
  assert.deepEqual((await readSplitBookmarks(new Blob([result.bytes]))).bookmarks, [{ title: 'Dispatch', pageNumber: 1 }]);
  const output = await PDFDocument.load(result.bytes);
  const destinations = annotationEntries(output.getPage(1)).map(({ dict }) => tagValue(dict, 'Dest')?.get(0));
  assert.deepEqual(destinations, [output.getPage(0).ref, output.getPage(0).ref, output.getPage(1).ref, undefined, undefined]);
});

test('uses exact protected link metadata on the detached copy and reports unknown or omitted targets', async () => {
  const native = await PDFDocument.create();
  const page = native.addPage([360, 480]);
  const rect = [24, 260, 125, 280];
  const { context } = native;
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect,
    Contents: PDFString.of('Internal reference'), A: { S: 'GoTo', D: PDFString.of('author target') } })));
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [140, 260, 240, 280],
    A: { S: 'GoToR', F: PDFString.of('supplement.pdf'), D: [0, name('Fit')] } })));
  const bytes = await native.save();
  const navigation = (links) => [{ box: { left: 0, bottom: 0, right: 360, top: 480 }, rotation: 0, links }];
  const source = { rect, contents: 'Internal reference', spelling: 'action' };
  const destination = { page: 1, type: 'FitH', values: [320] };
  for (const [target, skipped] of [[{ destination }, 0], [{ omitted: true }, 1]]) {
    const output = await prepareProtectedPageExtraction(bytes, navigation([{ ...source, ...target }]));
    assert.equal(output.skippedLinks, skipped);
    assert.equal(output.unverifiedLinks, false);
    const pdf = await PDFDocument.load(output.bytes);
    const [first, external] = annotationEntries(pdf.getPage(0)).map(({ dict }) => dict);
    assert.equal(first.has(name('A')), false);
    const view = tagValue(first, 'Dest');
    if (skipped) assert.equal(view, undefined);
    else assert.deepEqual(view.asArray(), [pdf.getPage(0).ref, name('FitH'), PDFNumber.of(320)]);
    const remote = tagValue(external, 'A');
    assert.equal(tagValue(remote, 'S'), name('GoToR'));
    assert.equal(tagValue(remote, 'F').decodeText(), 'supplement.pdf');
  }
  const ambiguous = await prepareProtectedPageExtraction(bytes, navigation([
    { ...source, destination }, { ...source, omitted: true },
  ]));
  assert.deepEqual(ambiguous, { bytes, skippedLinks: 0, unverifiedLinks: true });
  assert.deepEqual(await prepareProtectedPageExtraction(bytes, []), ambiguous);
  assert.deepEqual(await prepareProtectedPageExtraction(bytes, [{ ...navigation([])[0], rotation: 90 }]),
    { bytes, skippedLinks: 0, unverifiedLinks: false });
});

test('repairs protected links on reversed page boxes only when the visible geometry matches exactly', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([360, 250]);
  const rect = [124, 64, 40, 40];
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect,
    A: { S: 'GoTo', D: PDFString.of('detached chapter') } })));
  const link = { rect, spelling: 'action', destination: { page: 1, type: 'Fit', values: [] } };
  for (const [bounds, box] of [
    [[325, 235, 37, 19], { left: 37, bottom: 19, right: 325, top: 235 }],
    [[380, -20, -50, 260], { left: 0, bottom: 0, right: 360, top: 250 }],
  ]) {
    page.node.set(name('CropBox'), pdf.context.obj(bounds));
    const bytes = await pdf.save();
    const source = { box, rotation: 0, links: [link] };
    const result = await prepareProtectedPageExtraction(bytes, [source]);
    assert.equal(result.unverifiedLinks, false);
    const copy = await PDFDocument.load(result.bytes);
    const [{ dict }] = annotationEntries(copy.getPage(0));
    assert.deepEqual(tagValue(dict, 'Dest').asArray(), [copy.getPage(0).ref, name('Fit')]);
    assert.deepEqual(tagValue(dict, 'Rect').asArray().map(n => n.asNumber()), rect);
    for (const mismatch of [{ rotation: 90 }, { box: { ...box, right: box.right - 1 } },
      { links: [{ ...link, rect: [40, 40, 124, 64] }] }]) {
      const unchanged = await prepareProtectedPageExtraction(bytes, [{ ...source, ...mismatch }]);
      assert.deepEqual(unchanged, { bytes, skippedLinks: 0, unverifiedLinks: true });
    }
  }
  page.node.set(name('CropBox'), pdf.context.obj([37, 19, 37, 235]));
  const bytes = await pdf.save();
  const empty = { box: { left: 37, bottom: 19, right: 37, top: 235 }, rotation: 0, links: [link] };
  assert.deepEqual(await prepareProtectedPageExtraction(bytes, [empty]), { bytes, skippedLinks: 0, unverifiedLinks: true });
});

test('verifies the native protected copy even when its source inventory does not include an inserted layer', async () => {
  const bytes = await protectedLayeredExtractionPdf({ layered: false });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes }, { password: protectedLayerExtractionPassword });
    try {
      const { pages: before } = await doc.pages.list();
      const plain = await doc.pages.extract([before[0].ref]);
      assert.deepEqual((await prepareProtectedPageExtraction(plain, null)).bytes, plain);

      await doc.apply({ ops: [{ type: 'pages.insert', source: await layeredExtractionPdf(), position: 'end' }] });
      const { pages: after } = await doc.pages.list();
      const insertedCopy = await doc.pages.extract([after[3].ref]);
      const check = await PDFDocument.load(insertedCopy, { updateMetadata: false });
      assert.equal(check.catalog.has(name('OCProperties')), false);
      assert.deepEqual(check.getPage(0).node.Resources().lookup(name('Properties')).keys().map((key) => key.decodeText()).sort(),
        ['Alternate', 'Operating']);
      await assert.rejects(prepareProtectedPageExtraction(insertedCopy, null), { name: 'ExtractLayersError' });
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});

test('fails closed for unverifiable detached files and reachable optional membership dictionaries', async () => {
  await assert.rejects(prepareProtectedPageExtraction(new Uint8Array(), null), { name: 'ExtractLayersError' });
  await assert.rejects(prepareProtectedPageExtraction(await layeredExtractionPdf(), null), { name: 'ExtractLayersError' });
  for (const dictionary of [{ Type: 'OCMD', P: 'AnyOn' }, { OCGs: [] }]) {
    const document = await PDFDocument.create({ updateMetadata: false });
    const page = document.addPage();
    const membership = document.context.register(document.context.obj(dictionary));
    page.node.Resources().set(name('Properties'), document.context.obj({ Layer: membership }));
    await assert.rejects(prepareProtectedPageExtraction(await document.save(), null), { name: 'ExtractLayersError' });
  }
});

for (const reversed of [false, true]) test('verifies paired protected layer resources in any page order with ' +
  (reversed ? 'reversed' : 'ordinary') + ' crop corners', async () => {
  const bytes = await protectedLayeredExtractionPdf({ reversed });
  const password = protectedLayerExtractionPassword;
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes }, { password });
    try {
      const { pages } = await doc.pages.list();
      const task = getDocument({ data: bytes.slice(), password });
      let inventory;
      try {
        const config = await (await task.promise).getOptionalContentConfig();
        inventory = [...config].map(([id, group]) => [id, group.visible]);
      } finally { await task.destroy(); }
      const pageRefs = pages.map(({ ref }) => ref.objectNumber);
      const options = { password, inventory, pageRefs, indices: [1, 2, 3] };
      const source = await prepareProtectedLayerSource(qpdf, { ...options, file: new Blob([bytes]) });
      const extract = (indices) => doc.pages.extract(indices.map((number) => pages[number - 1].ref));
      const plain = await extract([1]);
      assert.deepEqual((await prepareProtectedPageExtraction(plain, null, source, [1])).bytes, plain);
      for (const indices of [[2], [3, 2], [2, 3]]) {
        const native = await extract(indices);
        const result = await prepareProtectedPageExtraction(native, null, source, indices);
        const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
        const config = copy.catalog.lookup(name('OCProperties'));
        const refs = config.lookup(name('OCGs')).asArray();
        assert.equal(refs.length, 2);
        assert.deepEqual(config.lookup(name('D')).lookup(name('OFF')).asArray(), [refs[1]]);
        for (const page of copy.getPages()) {
          const properties = page.node.Resources().lookup(name('Properties'));
          assert.equal(properties.get(name('Operating')), refs[0]);
          assert.equal(properties.get(name('Alternate')), refs[1]);
        }
        assert.deepEqual(copy.getPages().map((page) => page.getRotation().angle), indices.map((index) => index === 2 ? 90 : 0));
      }
      const reverse = await extract([3, 2]);
      await assert.rejects(prepareProtectedPageExtraction(reverse, null, source, [2, 3]), { name: 'ExtractLayersError' });
      await assert.rejects(prepareProtectedLayerSource(qpdf, { ...options, file: new Blob([bytes]), pageRefs: pageRefs.toReversed() }),
        /layer bindings/u);
      for (const optionsPatch of [{ unsupported: true }, { copy: false }]) {
        const file = new Blob([await protectedLayeredExtractionPdf(optionsPatch)]);
        await assert.rejects(prepareProtectedLayerSource(qpdf, { ...options, file }), /layer bindings/u);
      }
      assert.deepEqual(await doc.download({ mode: 'incremental' }), bytes);
      await doc.pages.rotate([pages[1].ref], 180);
      await assert.rejects(prepareProtectedPageExtraction(await extract([2]), null, source, [2]), { name: 'ExtractLayersError' });
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});

test('keeps original navigation labels on reordered pages and contiguous split members', async () => {
  const original = await PDFDocument.create();
  for (let index = 0; index < 6; index++) original.addPage();
  const tree = original.context.obj({ Nums: [
    0, { S: 'r' }, 2, { S: 'D', P: PDFHexString.fromText('図版-'), St: 8 },
    4, { P: PDFHexString.fromText('Plate') }, 5, { S: 'D', P: PDFHexString.fromText('Appendix-'), St: 3 },
  ] });
  original.catalog.set(name('PageLabels'), original.context.register(tree));
  const bytes = await original.save();

  for (const [indices, labels] of [
    [[5, 3, 2, 6], ['Plate', '図版-8', 'ii', 'Appendix-3']],
    [[3, 4], ['図版-8', '図版-9']],
  ]) {
    const copy = await copiedPages(bytes, indices);
    const result = await preparePageExtraction(await copy.save(), {
      source: new Blob([bytes]), indices, keepTags: false, keepBookmarks: false,
    });
    const task = getDocument({ data: new Uint8Array(result.bytes) });
    try { assert.deepEqual(await (await task.promise).getPageLabels(), labels); }
    finally { await task.destroy(); }
  }
});

test('keeps default PDF layers and shared group bindings on native selected pages', async () => {
  const bytes = await layeredExtractionPdf();
  const source = new Blob([bytes]);
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const live = await engine.open({ kind: 'bytes', bytes });
    try {
      const { pages } = await live.pages.list();
      const indices = [3, 2];
      const detached = await live.pages.extract(indices.map((page) => pages[page - 1].ref));
      for (const preserve of [true, false]) {
        const result = await preparePageExtraction(detached, { source, indices, keepTags: preserve, keepBookmarks: preserve });
        const output = await PDFDocument.load(result.bytes, { updateMetadata: false });
        const [first, second] = output.getPages();
        const properties = (page) => page.node.Resources().lookup(name('Properties'));
        for (const key of ['Operating', 'Alternate']) assert.equal(properties(first).get(name(key)), properties(second).get(name(key)));
        assert.equal(second.getRotation().angle, 90);
        assert.deepEqual(second.getCropBox(), { x: 17, y: 28, width: 445, height: 540 });
        const reader = getDocument({ data: result.bytes.slice() });
        try {
          const config = await (await reader.promise).getOptionalContentConfig();
          assert.deepEqual(config.getOrder()?.map((id) => [config.getGroup(id).name, config.getGroup(id).visible]),
            [['Operating layer', true], ['Alternate layout', false]]);
        } finally { await reader.destroy(); }
      }
      const plain = await live.pages.extract([pages[0].ref]);
      const result = await preparePageExtraction(plain, { source, indices: [1], keepTags: true, keepBookmarks: true });
      assert.deepEqual(result.bytes, plain);
    } finally { await live.close(); }
  } finally { await engine.destroy(); }
});

test('keeps detached bytes for an ordinary PDF without layers', async () => {
  const source = await PDFDocument.create({ updateMetadata: false });
  source.addPage();
  const bytes = await source.save();
  const copy = await copiedPages(bytes, [1]);
  const detached = await copy.save();
  const result = await preparePageExtraction(detached, { source: new Blob([bytes]), indices: [1], keepTags: false, keepBookmarks: false });
  assert.deepEqual(result.bytes, detached);
});

test('refuses unsupported configurations and missing copied layer bindings', async () => {
  const complex = await layeredExtractionPdf({ unsupported: true });
  await assert.rejects(openPageExtractionSource({ source: new Blob([complex]), keepTags: false, keepBookmarks: false }), { name: 'ExtractLayersError' });

  const source = await layeredExtractionPdf();
  const copy = await copiedPages(source, [2]);
  copy.getPage(0).node.Resources().lookup(name('Properties')).delete(name('Alternate'));
  await assert.rejects(preparePageExtraction(await copy.save(), { source: new Blob([source]), indices: [2], keepTags: true, keepBookmarks: true }),
    { name: 'ExtractLayersError' });
});

test('plans successive groups with portable filenames, a final partial group and normalized integer counts', () => {
  assert.deepEqual(splitByPageCount('CON.pdf', 10, ' ４ '), [
    { first: 1, last: 4, name: '_CON-pages-01-04.pdf' }, { first: 5, last: 8, name: '_CON-pages-05-08.pdf' },
    { first: 9, last: 10, name: '_CON-pages-09-10.pdf' },
  ]);
  assert.deepEqual(splitByPageCount('Guide.pdf', 5, '2').at(-1), { first: 5, last: 5, name: 'Guide-page-5.pdf' });
  for (const invalid of ['', '0', '-1', '2.3', '2e0', '6', '7']) assert.deepEqual(splitByPageCount('Guide.pdf', 6, invalid), []);
});

test('plans physical chapters from direct, name and string destinations and keeps the opening pages', async () => {
  const { pageCount, bookmarks } = await readSplitBookmarks(new Blob([await splitChaptersPdf()]));
  assert.deepEqual(bookmarks, [{ title: 'Review: 北区', pageNumber: 5 }, { title: 'Review: 北区', pageNumber: 2 },
    { title: 'Duplicate start', pageNumber: 5 }]);
  assert.deepEqual(splitByBookmarks(pageCount, bookmarks, 'Opening pages'), [
    { first: 1, last: 1, name: '01 Opening pages.pdf' }, { first: 2, last: 4, name: '02 Review_ 北区.pdf' },
    { first: 5, last: 8, name: '03 Review_ 北区.pdf' },
  ]);
  assert.deepEqual(splitByBookmarks(8, [{ title: 'Only the first page', pageNumber: 1 }], 'Opening pages'), []);
});

test('uses unique physical cut points and rounds a byte limit down without enlarging it', () => {
  assert.deepEqual(splitAfterPages('Guide.pdf', 12, [4, 1, 4, 10]), [
    { first: 1, last: 1, name: 'Guide-page-01.pdf' }, { first: 2, last: 4, name: 'Guide-pages-02-04.pdf' },
    { first: 5, last: 10, name: 'Guide-pages-05-10.pdf' }, { first: 11, last: 12, name: 'Guide-pages-11-12.pdf' },
  ]);
  assert.deepEqual(splitAfterPages('Guide.pdf', 12, [1, 12]), []);
  assert.equal(splitSizeLimit('０．００１', 'KiB'), 1);
  assert.equal(splitSizeLimit('.5', 'MiB'), 524288);
  assert.equal(splitSizeLimit('.5', 'MB'), 500000);
  assert.equal(splitSizeLimit('19,5', 'KB', ','), 19500);
  assert.equal(splitSizeLimit('０．００１', 'KB'), 1);
  assert.equal(splitSizeLimit('1.5', 'B'), 0);
  assert.equal(splitSizeLimit('0.9', 'B'), 0);
  assert.equal(splitSizeLimit('0.025', 'MiB'), 26214);
  assert.equal(splitSizeLimit('1e2', 'B'), 0);
  assert.equal(splitSizeLimit('1.2345', 'KiB'), 0);
  assert.equal(splitSizeLimit('9007199254740992', 'B'), 0);
});

test('yields fitting measured ranges and names the oversized page after an earlier group', async () => {
  const bytes = [100, 200, 550, 50];
  const copy = async (first, last) => ({ bytes: new Uint8Array(bytes.slice(first - 1, last).reduce((sum, size) => sum + size, 20)) });
  const signal = new AbortController().signal;
  const plan = fitPageGroups(4, 400, 900, copy, signal);
  const { value: group } = await plan.next();
  assert.deepEqual([group.first, group.last, group.result.bytes.byteLength], [1, 2, 320]);
  await assert.rejects(plan.next(), (error) => error instanceof PageSizeLimitError && error.page === 3 && error.bytes === 570);

  const recovered = [];
  for await (const { first, last, result } of fitPageGroups(4, 570, 900, copy, signal)) recovered.push([first, last, result.bytes.byteLength]);
  assert.deepEqual(recovered, [[1, 2, 320], [3, 3, 570], [4, 4, 70]]);
});

test('fits actual adjacent page copies when preserving their bookmark makes the pair smaller', async () => {
  const bytes = await splitSizeBoundaryPdf();
  const source = new Blob([bytes]);
  const prepare = await openPageExtractionSource({ source, keepTags: true, keepBookmarks: true });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const { pages } = await doc.pages.list();
      const measurements = [];
      const copy = async (first, last) => {
        const indices = Array.from({ length: last - first + 1 }, (_, index) => first + index);
        const detached = await doc.pages.extract(indices.map((page) => pages[page - 1].ref));
        const result = await prepare(detached, indices);
        measurements.push([first, last, result.bytes.byteLength]);
        return result;
      };
      const groups = [];
      for await (const { first, last, result } of fitPageGroups(pages.length, splitSizeBoundaryLimit, source.size, copy, new AbortController().signal)) {
        groups.push([first, last, result.bytes.byteLength]);
      }
      assert.deepEqual(groups.map(([first, last]) => [first, last]), [[1, 2], [3, 3]]);
      assert.ok(groups.every(([, , bytes]) => bytes <= splitSizeBoundaryLimit));
      assert.deepEqual(measurements[0].slice(0, 2), [1, 1]);
      assert.ok(measurements[0][2] > splitSizeBoundaryLimit);
      assert.deepEqual(measurements.slice(1), groups);
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});

test('reports the original singleton size when its adjacent pair also exceeds the limit', async (t) => {
  for (const [sourceBytes, expected] of [[400, [[1, 1], [1, 2]]], [100, [[1, 2], [1, 1]]]]) {
    await t.test(`probes each range once with a ${sourceBytes}-byte source estimate`, async () => {
      const measured = [];
      const plan = fitPageGroups(2, 100, sourceBytes, async (first, last) => {
        measured.push([first, last]);
        return { bytes: new Uint8Array(first === last ? 110 : 140) };
      }, new AbortController().signal);
      await assert.rejects(plan.next(), (error) => error instanceof PageSizeLimitError && error.page === 1 && error.bytes === 110);
      assert.deepEqual(measured, expected);
    });
  }
});

test('still rejects an oversized final page after fitting the first adjacent pair', async () => {
  const measured = [];
  const plan = fitPageGroups(3, 100, 300, async (first, last) => {
    measured.push([first, last]);
    return { bytes: new Uint8Array(first === last ? 110 : 100) };
  }, new AbortController().signal);
  const { value: { first, last, result } } = await plan.next();
  assert.deepEqual([first, last, result.bytes.byteLength], [1, 2, 100]);
  await assert.rejects(plan.next(), (error) => error instanceof PageSizeLimitError && error.page === 3 && error.bytes === 110);
  assert.deepEqual(measured, [[1, 1], [1, 2], [3, 3]]);
});

test('discards a fitting adjacent copy when its measurement is cancelled', async () => {
  const control = new AbortController();
  const measured = [];
  const plan = fitPageGroups(2, 100, 400, async (first, last) => {
    measured.push([first, last]);
    if (first !== last) control.abort();
    return { bytes: new Uint8Array(first === last ? 110 : 100) };
  }, control.signal);
  await assert.rejects(plan.next(), { name: 'AbortError' });
  assert.deepEqual(measured, [[1, 1], [1, 2]]);
});

test('does not accept a measured candidate after cancellation', async () => {
  const control = new AbortController();
  const plan = fitPageGroups(2, 100, 200, async () => {
    control.abort();
    return { bytes: new Uint8Array(10) };
  }, control.signal);
  await assert.rejects(plan.next(), { name: 'AbortError' });
});

test('keeps spaced hexadecimal web bookmarks during extraction and still rejects unsafe URLs', async () => {
  const source = await PDFDocument.create();
  source.addPage([300, 420]);
  const { context } = source;
  const root = context.nextRef();
  const urls = ['https://example.invalid/research/table4', 'https://example.invalid/a b', 'file:///report.pdf'];
  const refs = urls.map(() => context.nextRef());
  for (const [index, url] of urls.entries()) {
    const uri = PDFHexString.of(Buffer.from(url).toString('hex').replace(/.{7}/gu, '$& \n'));
    context.assign(refs[index], context.obj({ Title: PDFString.of('Research ' + index), Parent: root,
      Prev: refs[index - 1], Next: refs[index + 1], A: { S: 'URI', URI: uri } }));
  }
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1), Count: refs.length }));
  source.catalog.set(name('Outlines'), root);
  const original = await source.save();
  const copy = await copiedPages(original, [1]);
  const result = await preparePageExtraction(await copy.save(), {
    source: new Blob([original]), indices: [1], keepTags: false, keepBookmarks: true,
  });
  assert.equal(result.bookmarks, 1);
  const task = getDocument({ data: result.bytes, verbosity: 0 });
  try {
    const outline = await (await task.promise).getOutline();
    assert.deepEqual(outline.map(({ title, url }) => [title, url]), [['Research 0', urls[0]]]);
  } finally { await task.destroy(); }
});
