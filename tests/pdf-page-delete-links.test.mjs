import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookmarksTargetingDeletedPages } from '../src/pdf/bookmarks.js';
import { linkGeometryTask } from '../src/pdf/link-geometry.js';
import { removeDeletedNamedDestinations } from '../src/pdf/page-delete-named-destinations.js';
import { outlineObjects } from '../src/pdf/page-extract-outline.js';
import { pdfTreePairs, writePdfTree } from '../src/pdf/pdf-object-graph.js';
import { linksTargetingDeletedPages } from '../src/pdf/pdf-links.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { pageDeletionBookmarksPdf, pageDeletionLinksPdf } from './pdf-page-delete-links-fixture.mjs';

const name = PDFName.of;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

async function linkFacts(bytes, pageNumber) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  const source = pages.find(({ ref }) => ref.objectNumber === pageNumber);
  const links = source.node.Annots().asArray().map((ref) => {
    const link = pdf.context.lookup(ref);
    return [link.lookup(name('Contents'))?.decodeText(), {
      ref: String(ref), area: String(link.lookup(name('Rect'))),
      destination: link.lookup(name('Dest'))?.toString() ?? null, action: link.lookup(name('A'))?.toString() ?? null,
      border: link.lookup(name('Border'))?.toString() ?? null, appearance: link.lookup(name('AP'))?.toString() ?? null,
    }];
  });
  const outline = pdf.catalog.lookup(name('Outlines')).lookup(name('First'));
  return { pages: pages.map(({ ref }) => ref.objectNumber), links: new Map(links),
    form: pdf.getForm().getTextField('Account ID').getText(), bookmark: String(outline.lookup(name('Dest'))) };
}

test('clears only confirmed direct links in the same native deletion and restores them with one undo', async () => {
  const source = await pageDeletionLinksPdf();
  const original = source.slice();
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const doc = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const [{ ref: first }, { ref: second }, { ref: target }] = (await doc.pages.list()).pages;
    await doc.pages.reorder([first], { after: second });
    await doc.apply({ ops: [{ type: 'pages.rotate', pages: [target], rotation: 90 }] });
    const current = await doc.download({ mode: 'rewrite' });
    const before = await linkFacts(current, first.objectNumber);
    const { annotations } = await doc.annotations.list();
    const candidates = linksTargetingDeletedPages(annotations, [target]);
    assert.ok(candidates.length > 2);
    const file = new Blob([current], { type: 'application/pdf' });
    const { keys } = await linkGeometryTask('inspect-direct-links', { file, candidates });
    assert.equal(keys.length, 2);
    const misbound = candidates.map((candidate) => ({ ...candidate, source: second.objectNumber }));
    assert.deepEqual(await linkGeometryTask('inspect-direct-links', { file, candidates: misbound }), { keys: [] });
    const ops = candidates.filter(({ key }) => keys.includes(key))
      .map(({ ref, expectedTarget }) => ({ type: 'annotations.update', ref, expect: { target: expectedTarget }, patch: { target: null } }));
    const edit = await doc.apply({ ops: [...ops, { type: 'pages.delete', pages: [target] }] });
    const bytes = await doc.download({ mode: 'rewrite' });
    qpdf.FS.writeFile('/deleted.pdf', bytes);
    assert.equal(qpdf.callMain(['/deleted.pdf', '--suppress-recovery', '--check']), 0);
    const after = await linkFacts(bytes, first.objectNumber);
    assert.deepEqual(after.pages, before.pages.filter((id) => id !== target.objectNumber));
    assert.equal(after.form, '00072');
    assert.equal(after.bookmark, before.bookmark);
    const cleared = ['Direct GoTo', 'Direct destination'];
    for (const [label, original] of before.links) {
      assert.deepEqual(after.links.get(label), cleared.includes(label) ? { ...original, destination: null, action: null } : original, label);
    }
    await doc.apply({ undoOf: edit.meta.opId });
    assert.deepEqual(await linkFacts(await doc.download({ mode: 'rewrite' }), first.objectNumber), before);
    assert.deepEqual(source, original);
  } finally {
    await doc.close();
    await engine.destroy();
  }
});

function pdfValue(value) {
  if (value instanceof PDFDict) return Object.fromEntries(value.entries().map(([key, child]) => [String(key), pdfValue(child)]));
  if (value instanceof PDFArray) return value.asArray().map(pdfValue);
  return String(value);
}

async function bookmarkFacts(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const tree = pdf.catalog.lookup(name('Outlines'));
  const pending = [tree.get(name('First'))], items = [];
  while (pending.length) {
    const ref = pending.pop();
    if (!ref) continue;
    const item = pdf.context.lookup(ref);
    items.push({ number: ref.objectNumber, title: item.lookup(name('Title')).decodeText(), values: pdfValue(item) });
    pending.push(item.get(name('Next')), item.get(name('First')));
  }
  return { items, tree: pdfValue(tree), pages: pdf.getPages().map(({ ref }) => ref.objectNumber),
    names: pdfValue(pdf.catalog.lookup(name('Names'))), legacy: pdfValue(pdf.catalog.lookup(name('Dests'))),
    form: pdf.getForm().getTextField('Retained field').getText() };
}

test('clears only raw direct bookmarks to the removed page with existing links and preserves outline structure on undo and redo', async () => {
  const source = await pageDeletionBookmarksPdf();
  const original = source.slice();
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const doc = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const { pages: [, { ref: removed }, { ref: sameLabel }] } = await doc.pages.list();
    const outline = await doc.outline.get();
    assert.equal(outline.incomplete, false);
    const bookmarkTargets = bookmarksTargetingDeletedPages(outline.items, [removed]);
    const bookmarks = bookmarkTargets.map(({ objectNumber, target }) => ({ objectNumber, target }));
    const candidates = linksTargetingDeletedPages((await doc.annotations.list()).annotations, [removed]);
    const { keys, fieldIds, bookmarkIds } = await linkGeometryTask('inspect-page-deletion', {
      file: new Blob([source]), candidates, bookmarks,
    });
    const before = await bookmarkFacts(source);
    const cleared = before.items.filter(({ title, values }) =>
      title === 'Removed direct parent' || title === 'Removed action' ||
      title === 'Duplicate title' && values['/Dest'][0] === `${removed.objectNumber} 0 R`);
    assert.ok(bookmarks.length > cleared.length);
    assert.deepEqual(bookmarkIds, cleared.map(({ number }) => number));
    assert.equal(keys.length, 2);
    assert.deepEqual(fieldIds, []);
    const [parent] = cleared;
    assert.ok(before.items.some(({ values, title }) => title === 'Kept child' && values['/Parent'] === `${parent.number} 0 R`));
    assert.ok(before.items.some(({ values, title }) => title === 'Duplicate title' && values['/Dest'][0] === `${sameLabel.objectNumber} 0 R`));

    const linkEdits = candidates.filter(({ key }) => keys.includes(key))
      .map(({ ref, expectedTarget }) => ({ type: 'annotations.update', ref, expect: { target: expectedTarget }, patch: { target: null } }));
    const bookmarkEdits = bookmarkTargets.filter(({ objectNumber }) => bookmarkIds.includes(objectNumber))
      .map(({ ref, expectedTarget }) => ({ type: 'outline.update', ref, expect: { target: expectedTarget }, patch: { target: null } }));
    const deletion = await doc.apply({ ops: [...linkEdits, ...bookmarkEdits, { type: 'pages.delete', pages: [removed] }] });
    const edited = await doc.download({ mode: 'rewrite' });
    qpdf.FS.writeFile('/deleted-bookmarks.pdf', edited);
    const strict = qpdf.withDiagnostics(['/deleted-bookmarks.pdf', '--suppress-recovery', '--check']);
    assert.equal(strict.status, 0, strict.stderr);
    const after = { ...before, pages: before.pages.filter((id) => id !== removed.objectNumber), items: before.items.map((item) => {
      if (!bookmarkIds.includes(item.number)) return item;
      const { '/Dest': _destination, '/A': _action, ...values } = item.values;
      return { ...item, values };
    }) };
    assert.deepEqual(await bookmarkFacts(edited), after);
    const undo = await doc.apply({ undoOf: deletion.meta.opId });
    assert.deepEqual(await bookmarkFacts(await doc.download({ mode: 'rewrite' })), before);
    await doc.apply({ undoOf: undo.meta.opId });
    assert.deepEqual(await bookmarkFacts(await doc.download({ mode: 'rewrite' })), after);
    assert.deepEqual(source, original);
  } finally {
    await doc.close();
    await engine.destroy();
  }
});

test('bookmark planning requires a reachable reference, a matching page and a simple valid destination', async () => {
  const bytes = await pageDeletionBookmarksPdf();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const [, removed, kept] = pdf.getPages();
  const outlines = pdf.catalog.lookup(name('Outlines'));
  const head = outlines.get(name('First'));
  const node = pdf.context.lookup(head);
  const action = node.get(name('Next'));
  const detached = pdf.context.register(node.clone(pdf.context));
  const target = removed.ref.objectNumber;
  const plan = (objectNumber, page = target) => ({ objectNumber, target: page });
  pdf.context.lookup(action).set(name('AA'), pdf.context.obj({}));
  const child = node.get(name('First'));
  pdf.context.lookup(child).set(name('Dest'), pdf.context.obj([removed.ref, 'XYZ', 42]));
  const file = new Blob([await pdf.save({ useObjectStreams: false, updateFieldAppearances: false })]);
  assert.deepEqual(await linkGeometryTask('inspect-page-deletion', { file }), { keys: [], fieldIds: [] });
  assert.deepEqual(await linkGeometryTask('inspect-page-deletion', { file, bookmarks: [
    plan(head.objectNumber, kept.ref.objectNumber),
    plan(action.objectNumber),
    plan(detached.objectNumber),
    plan(child.objectNumber),
  ] }), { keys: [], fieldIds: [], bookmarkIds: [] });
  assert.deepEqual(await linkGeometryTask('inspect-page-deletion', { file, bookmarks: [plan(head.objectNumber)] }),
    { keys: [], fieldIds: [], bookmarkIds: [head.objectNumber] });
});

async function detachedNamedFixture() {
  const original = await PDFDocument.load(await pageDeletionBookmarksPdf(), { updateMetadata: false });
  const removed = new Set([original.getPage(1).ref]);
  original.removePage(1);
  const pdf = await PDFDocument.load(await saveNamedFixture(original), { updateMetadata: false });
  const outline = new Map([...outlineObjects(pdf)].map(({ node }) => [node.lookup(name('Title')).decodeText(), node]));
  const links = new Map(pdf.getPage(0).node.Annots().asArray().map((ref) => {
    const annotation = pdf.context.lookup(ref);
    return [annotation.lookup(name('Contents')).decodeText(), annotation];
  }));
  return { pdf, removed, outline, links };
}

const modernNames = (pdf) => pdf.catalog.lookup(name('Names'))?.lookup(name('Dests'));
const modernKeys = (pdf) => pdfTreePairs(modernNames(pdf), 'Names', 120).map(([key]) => key.decodeText());
const saveNamedFixture = (pdf) => pdf.save({ useObjectStreams: false, updateFieldAppearances: false });

test('removes verified legacy and modern destinations separately and clears only their ordinary holders', async () => {
  const { pdf, removed, outline, links } = await detachedNamedFixture();
  const { catalog, context } = pdf;
  const modern = outline.get('Removed modern child');
  const shared = modern.lookup(name('A'));
  const action = context.register(shared);
  modern.set(name('A'), action);
  catalog.set(name('OpenAction'), action);
  const remote = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [30, 40, 120, 54],
    A: { S: 'GoToR', F: PDFString.of('another.pdf'), D: PDFString.of('twin-dest') },
  }));
  pdf.getPage(0).node.addAnnot(remote);
  const remoteBefore = pdfValue(context.lookup(remote));
  const before = new Map(['External bookmark', 'Chained bookmark', 'Kept legacy same spelling', 'Kept modern'].map((title) =>
    [title, pdfValue(outline.get(title))]));
  const chained = pdfValue(links.get('Chained B'));
  assert.equal(removeDeletedNamedDestinations(pdf, removed), true);
  assert.deepEqual(modernKeys(pdf), ['modern-kept']);
  assert.deepEqual(catalog.lookup(name('Dests')).keys(), [name('twin-dest')]);
  assert.equal(modern.has(name('A')), false);
  assert.equal(outline.get('Removed legacy').has(name('Dest')), false);
  assert.equal(links.get('Modern B').has(name('Dest')), false);
  assert.equal(links.get('Legacy B').has(name('A')), false);
  assert.equal(catalog.has(name('OpenAction')), false);
  assert.equal(shared.lookup(name('D')).decodeText(), 'twin-dest');
  assert.deepEqual(pdfValue(context.lookup(remote)), remoteBefore);
  assert.deepEqual(pdfValue(links.get('Chained B')), chained);
  for (const [title, value] of before) assert.deepEqual(pdfValue(outline.get(title)), value, title);
  assert.equal(removeDeletedNamedDestinations(pdf, removed), false);

  const bytes = await saveNamedFixture(pdf);
  const qpdf = await openQpdf(wasm);
  qpdf.FS.writeFile('/named-destinations.pdf', bytes);
  const strict = qpdf.withDiagnostics(['/named-destinations.pdf', '--suppress-recovery', '--check']);
  assert.equal(strict.status, 0, strict.stderr);
  const loading = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const reader = await loading.promise;
    const names = await reader.getDestination('twin-dest');
    assert.equal(names[0].num, 15);
    assert.equal(names[1].name, 'FitH');
    assert.equal(names[2], 337);
    assert.equal(await reader.getPageIndex(names[0]), 1);
    assert.deepEqual(await reader.getPageLabels(), ['Front', 'Report', 'Report']);
  } finally { await loading.destroy(); }
});

test('leaves a dead key intact when a chained, shared, locked, or encoded alias holder cannot be cleared', async () => {
  for (const kind of ['chain', 'shared', 'locked', 'encoded']) {
    const { pdf, removed, outline, links } = await detachedNamedFixture();
    const { context } = pdf;
    const chained = outline.get('Chained bookmark').lookup(name('A'));
    const simple = outline.get('Removed modern child');
    if (kind === 'chain') chained.set(name('D'), PDFString.of('twin-dest'));
    if (kind === 'shared') {
      const action = context.register(simple.lookup(name('A')));
      simple.set(name('A'), action);
      chained.set(name('Next'), context.obj([action, chained.get(name('Next'))]));
    }
    if (kind === 'locked') links.get('Modern B').set(name('F'), context.obj(128));
    if (kind === 'encoded') links.get('Modern B').set(name('Dest'), PDFHexString.fromText('twin-dest'));
    const before = [pdfValue(simple), pdfValue(chained), pdfValue(links.get('Modern B'))];
    assert.equal(removeDeletedNamedDestinations(pdf, removed), true, kind);
    assert.deepEqual(modernKeys(pdf), ['modern-kept', 'twin-dest'], kind);
    assert.deepEqual(pdf.catalog.lookup(name('Dests')).keys(), [name('twin-dest')], kind);
    assert.deepEqual([pdfValue(simple), pdfValue(chained), pdfValue(links.get('Modern B'))], before, kind);
    assert.equal(removeDeletedNamedDestinations(pdf, removed), false, kind);
  }
});

test('rebuilds exact nesting limits without mutating a shared old names tree or live entry objects', async () => {
  const { pdf, removed } = await detachedNamedFixture();
  const { catalog, context } = pdf;
  const names = catalog.lookup(name('Names'));
  const stored = context.register(context.obj({ D: [pdf.getPage(2).ref, 'Fit'] }));
  const pairs = Array.from({ length: 70 }, (_, index) => [PDFString.of('control-' + String(index).padStart(2, '0')), stored]);
  const retired = PDFString.of('twin-dest');
  const detached = [...removed][0];
  const tree = writePdfTree(context, 'Names', [...pairs, [retired, context.obj([detached, 'Fit'])]]);
  names.set(name('Dests'), tree);
  names.set(name('EmbeddedFiles'), context.obj({ Names: [] }));
  catalog.set(name('PieceInfo'), context.obj({ Fixture: { Private: context.register(names) } }));
  const oldTable = context.lookup(tree);
  const lastLeaf = oldTable.lookup(name('Kids')).lookup(1);
  const before = pdfValue(lastLeaf);
  lastLeaf.set(name('Limits'), context.obj([retired, retired]));
  assert.equal(removeDeletedNamedDestinations(pdf, removed), false);
  assert.equal(catalog.lookup(name('Dests')).has(name('legacy-removed')), true);
  assert.equal(modernNames(pdf), oldTable);
  lastLeaf.set(name('Limits'), context.obj([pairs[64][0], retired]));
  assert.equal(removeDeletedNamedDestinations(pdf, removed), true);
  assert.deepEqual(pdfValue(lastLeaf), before);
  assert.equal(names.get(name('Dests')), tree);
  assert.equal(catalog.lookup(name('Names')).get(name('EmbeddedFiles')), names.get(name('EmbeddedFiles')));
  const rebuilt = modernNames(pdf);
  const limits = rebuilt.lookup(name('Kids')).asArray().map((child) => context.lookup(child).lookup(name('Limits')).asArray());
  assert.deepEqual(limits, [[pairs[0][0], pairs[63][0]], [pairs[64][0], pairs[69][0]]]);
  assert.deepEqual(pdfTreePairs(rebuilt, 'Names', 90).map(([, value]) => value), pairs.map(() => stored));
});

test('cleans an untagged two-page document whose only navigation is a retired name', async () => {
  const pdf = await PDFDocument.create();
  const kept = pdf.addPage(), removed = pdf.addPage();
  const key = PDFString.of('old');
  pdf.catalog.set(name('Names'), pdf.context.obj({ Dests: { Names: [key, [removed.ref, 'Fit']] } }));
  pdf.catalog.set(name('OpenAction'), pdf.context.obj({ S: 'GoTo', D: key }));
  assert.equal(removeDeletedNamedDestinations(pdf, new Set([removed.ref])), false);
  pdf.removePage(1);
  const detached = await PDFDocument.load(await saveNamedFixture(pdf), { updateMetadata: false });
  assert.equal(removeDeletedNamedDestinations(detached, new Set([removed.ref])), true);
  assert.equal(detached.catalog.has(name('StructTreeRoot')), false);
  assert.equal(detached.catalog.has(name('Names')), false);
  assert.equal(detached.catalog.has(name('OpenAction')), false);
  assert.deepEqual(detached.getPages().map(({ ref }) => ref), [kept.ref]);
});
