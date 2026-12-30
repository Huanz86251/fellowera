import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { selectSourceBookmarks, sourceBookmarkOperations, sourceBookmarks } from '../src/pdf/bookmarks.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { readNativePageDestination } from '../src/pdf/page-extract-links.js';
import { readNativePageBookmarks } from '../src/pdf/page-extract-outline.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { scanPageInsertionRelations, transferPageTags } from '../src/pdf/tagged-pages.js';
import { annotationEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { calculatedFormPdf } from './pdf-fixture.mjs';
import { insertionLinkFixture, insertionLinkUri } from './pdf-page-insertion-links-fixture.mjs';
import { layeredExtractionPdf } from './pdf-page-extract-layer-fixture.mjs';

const name = PDFName.of;
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const engineFor = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

function pageLinks(pdf, index) {
  return new Map(annotationEntries(pdf.getPage(index)).filter(({ dict }) => tagValue(dict, 'Subtype') === name('Link'))
    .map(({ dict }) => [tagValue(dict, 'Contents').decodeText(), dict]));
}

function target(pdf, link) {
  return readNativePageDestination(pdf, tagValue(link, 'Dest') ?? tagValue(tagValue(link, 'A'), 'D'));
}

async function nativeInsertion(engine, host, donor, numbers) {
  const origin = await engine.open({ kind: 'bytes', bytes: donor });
  const { pages } = await origin.pages.list();
  const full = numbers.length === pages.length && numbers.every((page, index) => page === index + 1);
  const source = full ? donor : await origin.pages.extract(numbers.map((number) => pages[number - 1].ref));
  const outline = await origin.outline.get();
  const bookmarks = selectSourceBookmarks(sourceBookmarks(outline.items, pages), numbers, 'keep', 'donor.pdf');
  await origin.close();

  const target = await engine.open({ kind: 'bytes', bytes: host });
  try {
    const { pages } = await target.pages.list();
    await target.objectNumbers.reserve(bookmarks.length + numbers.length);
    const objectNumbers = numbers.map(() => target.objectNumbers.take());
    const pageNumbers = new Map(numbers.map((from, i) => [from, objectNumbers[i]]));
    const { items } = await target.apply({ ops: [
      { type: 'pages.insert', source, position: { before: pages[1].ref }, objectNumbers },
      ...sourceBookmarkOperations(bookmarks, pageNumbers, () => target.objectNumbers.take()),
    ] });
    const insertion = items[0];
    const mapping = insertion.insertedPages.map((ref, i) => ({
      from: numbers[i], to: insertion.layout.pages.find((page) => page.ref.objectNumber === ref.objectNumber).index,
    }));
    return { bytes: await target.download({ mode: 'rewrite' }), mapping };
  } finally { await target.close(); }
}

test('binds inserted page links to retained donor pages and keeps existing host links, outlines, and form widgets', async () => {
  const engine = engineFor();
  const qpdf = await openQpdf(wasm);
  const donor = await insertionLinkFixture({ donor: true });
  const host = await open(await insertionLinkFixture());
  const names = tagValue(tagValue(tagValue(host.catalog, 'Names'), 'Dests'), 'Names');
  names.push(PDFString.of('omitted'));
  names.push(host.context.obj([host.getPage(1).ref, 'Fit']));
  const receiver = await host.save({ updateFieldAppearances: false, useObjectStreams: false });
  const file = new File([donor], 'donor.pdf', { type: 'application/pdf' });
  try {
    for (const numbers of [[1, 3], [1, 2, 3]]) {
      const native = await nativeInsertion(engine, receiver, donor, numbers);
      const before = await open(native.bytes);
      const broken = pageLinks(before, 1);
      assert.equal(target(before, broken.get('Named donor details')).page, numbers.length + 2);
      assert.equal(target(before, broken.get('Omitted donor draft')).page, numbers.length + 2);
      assert.equal(target(before, broken.get('Direct donor details')), null);
      const { bytes } = await transferPageTags(native.bytes, [{ file, mapping: native.mapping, keepLinks: true }]);
      checkRevisionStructure(qpdf, bytes);
      const reopened = await engine.open({ kind: 'bytes', bytes });
      try {
        const strict = await reopened.download({ mode: 'rewrite' });
        checkRevisionStructure(qpdf, strict);
        const after = await open(strict), donorLinks = pageLinks(after, 1), hostLinks = pageLinks(after, 0);
        for (const label of ['Named donor details', 'Named donor action', 'Legacy donor details', 'Direct donor details']) {
          assert.deepEqual(target(after, donorLinks.get(label)), { page: numbers.length + 1, type: 'XYZ', values: [45, 470, 1.2] });
        }
        assert.equal(String(tagValue(tagValue(donorLinks.get('Named donor action'), 'A'), 'S')), '/GoTo');
        assert.equal(target(after, donorLinks.get('Omitted donor draft'))?.page, numbers.length === 3 ? 3 : undefined);
        assert.equal(tagValue(tagValue(donorLinks.get('Technical web guide'), 'A'), 'URI').decodeText(), insertionLinkUri);
        assert.equal(target(after, hostLinks.get('Named host details')).page, numbers.length + 2);
        assert.equal(target(after, hostLinks.get('Legacy host receipt')).page, 1);
        assert.deepEqual(readNativePageBookmarks(after).map(({ title, pageNumber }) => [title, pageNumber]), [
          ['Host destination', numbers.length + 2], ['Donor destination', numbers.length + 1],
        ]);
        assert.equal(after.getForm().getTextField('Host ID').getText(), 'H-002');
        assert.equal(after.getForm().getTextField('Donor ID').getText(), 'D-003');
      } finally { await reopened.close(); }
    }
  } finally { await engine.destroy(); }
});

test('scans just selected pages for eligible donor links', async () => {
  const file = new File([await insertionLinkFixture({ donor: true })], 'donor.pdf', { type: 'application/pdf' });
  const donor = { file, total: 3 };
  assert.deepEqual(await scanPageInsertionRelations([
    { ...donor, index: 2, numbers: [2, 3] }, { ...donor, index: 5, numbers: [3, 1] },
  ]), { links: [5], formResets: [] });
});

test('refuses an insertion when the page tree disagrees with the selected source preview', async () => {
  const source = await open(await layeredExtractionPdf());
  source.catalog.Pages().set(name('Count'), PDFNumber.of(1));
  const bytes = await source.save({ updateFieldAppearances: false, useObjectStreams: false });
  const file = new File([bytes], 'inconsistent-layer-count.pdf', { type: 'application/pdf' });
  await assert.rejects(scanPageInsertionRelations([{ file, index: 0, total: 1, numbers: [1] }]), {
    name: 'PageInsertionSourceError', message: /page tree does not match the preview/u,
  });
});

// Exercise the production worker and transferable buffers after the native engine has started.
function installInsertionWorker(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const bridge = new URL('data:text/javascript,' + encodeURIComponent(`
    import { parentPort, workerData } from 'node:worker_threads';
    globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
    await import(workerData);
    parentPort.on('message', (data) => self.onmessage({ data }));
  `));
  class InsertionWorker extends Worker {
    constructor(url) {
      super(bridge, { workerData: url.href, execArgv: [] });
      this.on('message', (data) => this.onmessage({ data }));
      this.on('error', (error) => this.onerror(error));
    }
  }
  Object.defineProperty(globalThis, 'Worker', { value: InsertionWorker, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
}

async function pageImportInNode() {
  const assets = registerHooks({ resolve(specifier, context, next) {
    if (specifier.endsWith('?worker&url') || /^(?:@embedpdf\/|pdfjs-dist\/).*[?&]url(?:&|$)/u.test(specifier)) {
      return { shortCircuit: true, url: 'data:text/javascript,export%20default%20%22%22' };
    }
    return next(specifier, context);
  } });
  try { return await import('../src/pdf/edit/page-import.js'); }
  finally { assets.deregister(); }
}

test('keeps a later page insertion from activating a receiving calculation with a missing input', async (t) => {
  const { insertSelectedPagesWithTags, unboundPageInsertionCalculations } = await pageImportInNode();
  const source = await open(await calculatedFormPdf());
  source.getForm().removeField(source.getForm().getTextField('Units'));
  const { signal } = new AbortController();
  const engine = engineFor();
  const receiver = await engine.open({ kind: 'bytes', bytes: await source.save({ updateFieldAppearances: false }) });
  const editor = {
    document: receiver,
    async withWorkingCopy(task) {
      const prior = await receiver.download({ mode: 'rewrite' });
      const copy = await engine.open({ kind: 'bytes', bytes: prior });
      try { return await task(copy, prior.byteLength, prior); }
      finally { await copy.close(); }
    },
    replace() { assert.fail('A rejected insertion must not adopt a working copy'); },
  };
  try {
    installInsertionWorker(t);
    const before = await receiver.forms.list();
    const beforePages = await receiver.pages.list();
    const input = await PDFDocument.create();
    const field = input.getForm().createTextField('Units');
    field.setText('4');
    field.addToPage(input.addPage());
    const donor = { file: new File([await input.save()], 'Unrelated-inputs.pdf'), total: 1, numbers: [1], extractAllowed: true };
    const relations = await scanPageInsertionRelations([{ ...donor, index: 0 }]);
    assert.deepEqual(relations, { links: [], formResets: [] });

    const unboundInputs = await unboundPageInsertionCalculations(receiver, signal);
    assert.deepEqual(unboundInputs, ['Units']);
    await assert.rejects(insertSelectedPagesWithTags(editor, [donor], 2, signal, undefined, { ...relations, unboundInputs }),
      { name: 'CopiedFormCalculationError' });
    assert.deepEqual(await receiver.forms.list(), before);
    assert.deepEqual(await receiver.pages.list(), beforePages);
  } finally {
    await receiver.close();
    await engine.destroy();
  }
});

async function croppedReceiver(engine) {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 720]);
  pdf.addPage([600, 720]);
  pdf.catalog.Pages().set(name('Rotate'), pdf.context.obj(90));
  pdf.catalog.Pages().set(name('CropBox'), pdf.context.obj([60, 110, 510, 630]));
  return engine.open({ kind: 'bytes', bytes: await pdf.save() });
}

const pageGeometry = (page) => [page.getRotation().angle, page.getMediaBox(), page.getCropBox()];

test('retains defaults and explicit boxes when inserting a PDF into a rotated and cropped page tree', async (t) => {
  const { insertSelectedPages } = await pageImportInNode();
  const engine = engineFor();
  const receiver = await croppedReceiver(engine);
  try {
    installInsertionWorker(t);
    const before = (await open(await receiver.download({ mode: 'rewrite' }))).getPages().map(pageGeometry);
    const donor = await PDFDocument.create();
    donor.addPage([612, 792]).drawText('Above the inherited crop', { x: 20, y: 730 });
    const explicit = donor.addPage([500, 700]);
    explicit.setCropBox(15, 33, 460, 650);
    explicit.node.set(name('Rotate'), donor.context.obj(270));
    const expected = donor.getPages().map(pageGeometry);
    const file = new File([await donor.save()], 'letter.pdf');
    const source = { file, total: 2, numbers: [1, 2], extractAllowed: true };
    const { pages } = await receiver.pages.list();
    const result = await insertSelectedPages(receiver, [source], { before: pages[1].ref }, new AbortController().signal);
    assert.equal(result.insertedPages.length, 2);
    const output = await open(await receiver.download({ mode: 'rewrite' }));
    assert.deepEqual(output.getPages().map(pageGeometry), [before[0], ...expected, before[1]]);
  } finally {
    await receiver.close();
    await engine.destroy();
  }
});

test('adds an upright blank sheet matching the displayed paper without inheriting the receiving crop', async () => {
  const { insertBlankPage } = await pageImportInNode();
  const { blankPageSize } = await import('../src/pdf/edit/page-tools.js');
  const engine = engineFor();
  const receiver = await croppedReceiver(engine);
  try {
    const { pages } = await receiver.pages.list();
    const size = blankPageSize(pages[0]);
    assert.deepEqual(size, { width: 520, height: 450 });
    const result = await insertBlankPage(receiver, size, { after: pages[0].ref }, new AbortController().signal);
    assert.equal(result.insertedPages.length, 1);
    const box = { x: 0, y: 0, ...size };
    const output = await open(await receiver.download({ mode: 'rewrite' }));
    assert.deepEqual(pageGeometry(output.getPage(1)), [0, box, box]);
  } finally {
    await receiver.close();
    await engine.destroy();
  }
});

test('leaves the native receiver unchanged when a later source has more pages than were reviewed', async (t) => {
  const { insertSelectedPages } = await pageImportInNode();
  const engine = engineFor();
  const receiver = await engine.open({ kind: 'bytes', bytes: await insertionLinkFixture() });
  try {
    installInsertionWorker(t);
    const before = await receiver.pages.list();
    const single = await PDFDocument.create();
    single.addPage([224, 336]);
    const plainBytes = await single.save();
    const source = (bytes, label) => ({ file: new File([bytes], label, { type: 'application/pdf' }),
      total: 1, numbers: [1], extractAllowed: true, encrypted: false });
    const plain = source(plainBytes, 'one-page.pdf');
    const stale = source(await layeredExtractionPdf(), 'review-no-longer-matches.pdf');
    const signal = new AbortController().signal;
    await assert.rejects(insertSelectedPages(receiver, [plain, stale], 'end', signal), { name: 'PageInsertionSourceError' });
    assert.deepEqual(await receiver.pages.list(), before);
    const result = await insertSelectedPages(receiver, [plain], 'end', signal);
    assert.equal(result.insertedPages.length, 1);
    assert.equal(result.layout.pages.length, before.pages.length + 1);
  } finally {
    await receiver.close();
    await engine.destroy();
  }
});

test('rejects a copied annotation whose unique page ownership cannot be verified', async () => {
  const engine = engineFor();
  const [host, donor] = await Promise.all([insertionLinkFixture(), insertionLinkFixture({ donor: true })]);
  try {
    const { bytes, mapping } = await nativeInsertion(engine, host, donor, [1, 3]);
    const output = await open(bytes);
    output.getPage(0).node.addAnnot(output.getPage(1).node.Annots().get(0));
    const shared = await output.save({ updateFieldAppearances: false, useObjectStreams: false });
    const file = new File([donor], 'donor.pdf', { type: 'application/pdf' });
    await assert.rejects(transferPageTags(shared, [{ file, mapping, keepLinks: true }]), { name: 'InsertLinksError' });
  } finally { await engine.destroy(); }
});

test('keeps inserted page layers independent of same-name receiving layers and the receiving default', async () => {
  const engine = engineFor();
  const qpdf = await openQpdf(wasm);
  const donor = await layeredExtractionPdf();
  const host = await open(donor);
  const originalRegistry = tagValue(host.catalog, 'OCProperties');
  const originalDefault = tagValue(originalRegistry, 'D');
  const [operating, alternate] = tagValue(originalRegistry, 'OCGs').asArray();
  originalDefault.set(name('BaseState'), name('OFF'));
  originalDefault.set(name('ON'), host.context.obj([alternate]));
  originalDefault.set(name('OFF'), host.context.obj([operating]));
  originalDefault.set(name('Order'), host.context.obj([alternate, operating]));
  originalDefault.set(name('Creator'), PDFString.of('Existing layer author'));
  const receiver = await host.save({ updateFieldAppearances: false, useObjectStreams: false });
  const file = new File([donor], 'donor.pdf', { type: 'application/pdf' });
  try {
    assert.deepEqual(await scanPageInsertionRelations([
      { file, index: 0, total: 3, numbers: [1] }, { file, index: 1, total: 3, numbers: [2] },
    ]), { links: [], formResets: [], layers: [1] });
    async function stage(receiving) {
      const original = await engine.open({ kind: 'bytes', bytes: receiving });
      let snapshot;
      try { snapshot = await original.download({ mode: 'rewrite' }); }
      finally { await original.close(); }
      const native = await nativeInsertion(engine, snapshot, donor, [2]);
      return transferPageTags(native.bytes, [{ file, mapping: native.mapping, keepLayers: true }], snapshot);
    }
    await assert.rejects(stage(receiver), {
      name: 'PageInsertionLayerError', message: /visible layer.*share its name/u,
    });
    originalDefault.set(name('BaseState'), host.context.register(name('OFF')));
    const indirectDefault = await host.save({ updateFieldAppearances: false, useObjectStreams: false });
    await assert.rejects(stage(indirectDefault), {
      name: 'PageInsertionLayerError', message: /visible layer.*share its name/u,
    });
    originalDefault.set(name('BaseState'), name('OFF'));
    for (const [ref, label] of [[operating, 'Receiving operating'], [alternate, 'Receiving alternate']]) {
      host.context.lookup(ref).set(name('Name'), PDFString.of(label));
    }
    const distinct = await host.save({ updateFieldAppearances: false, useObjectStreams: false });
    const { bytes } = await stage(distinct);
    checkRevisionStructure(qpdf, bytes);
    const saved = await open(bytes);
    assert.equal(saved.getPage(1).getRotation().angle, 90);
    const registry = tagValue(saved.catalog, 'OCProperties');
    const config = tagValue(registry, 'D');
    const refs = (dictionary, key) => tagValue(dictionary, key).asArray().map(String);
    const [hostOperating, hostAlternate, donorOperating, donorAlternate] = refs(registry, 'OCGs');
    assert.equal(new Set(refs(registry, 'OCGs')).size, 4);
    assert.deepEqual([hostOperating, hostAlternate], [String(operating), String(alternate)]);
    assert.equal(tagValue(config, 'BaseState'), name('OFF'));
    assert.equal(tagValue(config, 'Creator').decodeText(), 'Existing layer author');
    assert.deepEqual(refs(config, 'Order'), [hostAlternate, hostOperating, donorOperating, donorAlternate]);
    assert.deepEqual(refs(config, 'ON'), [hostAlternate, donorOperating]);
    assert.deepEqual(refs(config, 'OFF'), [hostOperating, donorAlternate]);
    const bindings = (page) => Object.fromEntries(tagValue(saved.getPage(page).node.Resources(), 'Properties')
      .entries().map(([key, ref]) => [key.decodeText(), String(ref)]));
    assert.deepEqual(bindings(1), { Operating: donorOperating, Alternate: donorAlternate });
    assert.deepEqual(bindings(2), { Operating: hostOperating, Alternate: hostAlternate });
  } finally { await engine.destroy(); }
});
