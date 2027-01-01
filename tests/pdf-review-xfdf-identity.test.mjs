import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFString } from 'pdf-lib';
import { importPdfReview, localEngine, reversePdfChanges } from './fixtures/pdf-annotation-engine.mjs';
import { createReviewXfdf, parseReviewXfdf } from '../src/pdf/review-xfdf.js';

const { annotationKey, buildCommentThreads } = await import('@embedpdf/engine-core/public');
const { planReviewImport, reviewBundle, reviewExportThreads, selectedReviewImports } = await import('../src/pdf/review-exchange.js');
const parse = async rows => parseReviewXfdf(await createReviewXfdf({ filename: 'Return.pdf', rows }).text()).rows;
const note = (name, contents, inreplyto, extra = {}) => ({
  page: 0, rect: '70,90,90,110', kind: 'text', name, contents, inreplyto, ...extra,
});

test('compares the parent, relationship and ancestors before attaching a new XFDF reply', async () => {
  const pages = [{ index: 0, ref: { kind: 'objectNumber', objectNumber: 3 }, size: { width: 400, height: 600 },
    pdfCropBox: { left: 0, bottom: 0, right: 400, top: 600 } }];
  const a = note('a', 'First'), b = note('b', 'Second');
  const reply = note('r', 'Done', 'a');
  const child = note('c', 'Confirm', 'r');
  const plan = await parse([a, b, reply]);
  const { bundle } = reviewBundle(planReviewImport(plan, pages, []), pages);
  const current = bundle.items.map(item => item.data);
  const inspect = async rows => planReviewImport(await parse(rows), pages, current);
  const states = async rows => (await inspect(rows)).map(row => row.status);
  const linked = await inspect([child, reply, a]);
  assert.deepEqual(linked.map(row => row.status), ['ready', 'duplicate', 'duplicate']);
  assert.deepEqual(linked[0].parent.existing, current[2].ref);
  for (const changed of [{ inreplyto: 'b' }, { inreplyto: null }, { replytype: 'Group' }]) {
    const moved = { ...reply, ...changed };
    assert.deepEqual(await states([child, moved]), ['parent', 'conflict']);
    assert.deepEqual(await states([reply, moved, child]), ['conflict', 'repeated', 'parent']);
  }
  const [anonymous] = await inspect([note(null, 'Done', 'b')]);
  assert.equal(anonymous.status, 'ready');
  assert.deepEqual(anonymous.parent.existing, current[1].ref);
  assert.deepEqual(await states([child, reply, { ...a, contents: 'Changed' }]), ['parent', 'parent', 'conflict']);
  assert.deepEqual(await states([child, reply, { ...a, rect: '700,900,720,920' }]), ['parent', 'parent', 'outside']);
});

async function reviewPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const first = pdf.addPage([400, 600]), second = pdf.addPage([400, 600]);
  function add(page, name, contents, extra = {}, direct = false) {
    const annotation = pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [70, 90, 90, 110], P: page.ref, F: 4,
      ...(name && { NM: PDFString.of(name) }), Contents: PDFString.of(contents), ...extra });
    const ref = direct ? annotation : pdf.context.register(annotation);
    page.node.addAnnot(ref);
    return ref;
  }
  add(first, null, 'Inline one', {}, true);
  add(first, null, 'Inline two', {}, true);
  add(first, null, 'Unnamed indirect');
  add(first, 'strata-comment-object-' + first.ref.objectNumber + '-base-0', 'Authored name');
  add(first, 'same', 'Repeated one');
  const other = add(first, 'same', 'Repeated two');
  add(first, 'child', 'Correct branch', { IRT: other, RT: 'R', F: 32 });
  const parent = add(first, 'root', 'Page one');
  add(second, 'root', 'Page two');
  add(first, 'recent', '', { IRT: parent, RT: 'R', F: 34, T: PDFString.of('Alex'),
    State: PDFString.of('Accepted'), StateModel: PDFString.of('Review'), M: PDFString.of('D:20251122120000Z') });
  return pdf.save({ useObjectStreams: false });
}

const list = async doc => (await doc.annotations.list()).annotations;

test('assigns collision-free XFDF names to inline, unnamed and same-name annotations on each physical page', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const doc = await engine.open({ kind: 'bytes', bytes: await reviewPdf() });
  try {
    const { pages } = await doc.pages.list();
    const current = await list(doc);
    const rows = reviewExportThreads(current, pages).threads.flatMap(thread => thread.rows);
    assert.equal(rows.length, 10);
    assert.equal(new Set(rows.map(row => row.page + ':' + row.name)).size, rows.length);
    assert.deepEqual(rows.filter(row => row.name === 'root').map(row => row.page), [0, 1]);
    assert.equal(rows.find(row => row.name === 'child').inreplyto, rows.find(row => row.contents === 'Repeated two').name);
    assert.ok(rows.every(row => row.name && !row.name.includes('undefined')));
    const incoming = await parse(rows);
    assert.ok(planReviewImport(incoming, pages, current).every(row => row.status === 'duplicate'));
    const fresh = planReviewImport(incoming, pages, []);
    assert.equal(selectedReviewImports(fresh, new Set()).length, rows.length);
    const generated = rows.find(row => row.contents === 'Inline one').name;
    const replies = await parse([note('a', 'Ambiguous', 'same'), note('b', 'No matching parent', generated)]);
    assert.deepEqual(planReviewImport(replies, pages, current).map(row => row.status), ['parent', 'parent']);
  } finally { await doc.close(); await engine.destroy(); }
});

test('preserves review chronology, locks and undo when restoring XFDF replies to an existing parent', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const doc = await engine.open({ kind: 'bytes', bytes: await reviewPdf() });
  const signal = AbortSignal.timeout(20_000);
  try {
    const { pages } = await doc.pages.list();
    const old = note('prior', '', 'root', { title: 'Alex', state: 'Rejected', statemodel: 'Review',
      modifiedAt: '2025-11-20T12:00:00Z', flags: 'hidden,noview' });
    const data = await parse([old, note('locked', 'Keep', 'root', { flags: 'locked,lockedcontents,readonly' })]);
    const chosen = new Set([0, 1]);
    const apply = options => importPdfReview(doc, data, chosen, signal, { reviewedPages: pages, ...options });
    const before = await list(doc);
    const keys = items => items.map(item => annotationKey(item.ref));
    await assert.rejects(apply({ reviewedPages: [{ ...pages[0], rotation: 90 }, pages[1]] }), /page or comments changed/u);
    await assert.rejects(apply({ verify: async () => { throw new Error('Review rejected'); } }), /Review rejected/u);
    assert.deepEqual(keys(await list(doc)), keys(before));
    const { operations } = await apply();
    function check(items) {
      const thread = buildCommentThreads(items).find(entry => entry.root.contents === 'Page one');
      assert.equal(thread.review.lastChange.state, 'accepted');
      const locked = items.find(item => item.nm === 'locked');
      assert.ok(locked.readOnly && locked.locked && locked.lockedContents);
      assert.equal(locked.modifiedAt, null);
      const prior = items.find(item => item.nm === 'prior');
      assert.equal(prior.modifiedAt, old.modifiedAt);
      assert.deepEqual(prior.reply.to, thread.root.ref);
      assert.deepEqual(planReviewImport(data, pages, items).map(row => row.status), ['duplicate', 'duplicate']);
      return prior;
    }
    check(await list(doc));
    const undo = await reversePdfChanges(doc, operations, signal);
    assert.deepEqual(keys(await list(doc)), keys(before));
    await reversePdfChanges(doc, undo, signal);
    const current = await list(doc);
    const prior = check(current);
    const reopened = await engine.open({ kind: 'bytes', bytes: await doc.download({ mode: 'rewrite' }) });
    try { check(await list(reopened)); } finally { await reopened.close(); }
    const changes = await parse([{ ...old, statemodel: 'Custom' }, { ...old, name: null, modifiedAt: '2025-11-23T12:00:00Z' }]);
    assert.deepEqual(planReviewImport(changes, pages, current).map(row => row.status), ['conflict', 'ready']);
    await doc.apply({ ops: [{ type: 'annotations.update', ref: prior.ref,
      patch: { contents: 'Edited by the user', modifiedAt: prior.modifiedAt } }] });
    assert.ok(Date.parse((await list(doc)).find(item => item.nm === 'prior').modifiedAt) > Date.parse(prior.modifiedAt));
  } finally { await doc.close(); await engine.destroy(); }
});
