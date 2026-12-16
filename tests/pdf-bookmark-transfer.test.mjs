import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createBookmarkArchive, readBookmarkArchive } from '../src/pdf/bookmark-archive.js';
import { matchBookmarkTransfer, planBookmarkTransfer, retainBookmarkBranches } from '../src/pdf/bookmark-transfer.js';
import { scanBookmarkPages } from '../src/pdf/bookmark-page-evidence.js';
import { bookmarkTransferFixture, duplicateTitle, ledgerTitle, rotatedTitle, startupTitle, unresolvedTitle } from './pdf-bookmark-transfer-fixture.mjs';

const fit = { kind: 'fit' };
const records = [
  { id: 1, title: startupTitle, pageNumber: 2, destination: { kind: 'xyz', x: 61, y: 92, zoom: 1.25 }, parentId: null, open: true },
  { id: 2, title: rotatedTitle, pageNumber: 3, destination: { kind: 'xyz', x: 116, y: 614, zoom: 1.5 }, parentId: 1 },
  { id: 3, title: ledgerTitle, pageNumber: 4, destination: { kind: 'fitR', x: 58, y: 75, width: 469, height: 284 }, parentId: null },
  { id: 4, title: duplicateTitle, pageNumber: 5, destination: fit, parentId: null },
  { id: 5, title: unresolvedTitle, pageNumber: 6, destination: fit, parentId: null },
];

async function pdfFixture(revised) {
  const loading = getDocument({ data: await bookmarkTransferFixture({ revised }), verbosity: 0 });
  const pdf = await loading.promise;
  return { page: (number) => pdf.getPage(number), pageLabels: () => pdf.getPageLabels(), close: () => loading.destroy() };
}

test('matches distinct page text across reorder and preserves a native view only with its matching frame', async () => {
  const [donor, receiver] = await Promise.all([pdfFixture(false), pdfFixture(true)]);
  const signal = AbortSignal.timeout(10000);
  try {
    const { pages: evidence } = await scanBookmarkPages(donor, [2, 3, 4, 5, 6], [], signal);
    const scope = [1, 2, 3, 4, 5, 6, 7, 8];
    const labels = await receiver.pageLabels();
    const pages = await Promise.all(scope.map(async (number) => {
      const [left, bottom, right, top] = (await receiver.page(number)).view;
      return { label: labels[number - 1], size: { width: right - left, height: top - bottom } };
    }));
    const scan = await scanBookmarkPages(receiver, scope, records, signal, undefined, { allPages: 8 });
    assert.equal(scan.complete, true);
    const rows = matchBookmarkTransfer({ items: records, evidence }, scan, pages);
    assert.deepEqual(rows.map(({ status, pageNumber }) => [status, pageNumber]), [
      ['layout', 4], ['title', 2], ['layout', 6], ['ambiguous', undefined], ['review-label', undefined],
    ]);
    assert.deepEqual(rows[0].destination, records[0].destination);
    assert.equal(rows[1].destination.zoom, 1.5);
    assert.ok(Math.abs(rows[1].destination.x - 155.32) < .02);
    assert.ok(Math.abs(rows[1].destination.y - 585) < .02);
    assert.deepEqual(rows[2].destination, records[2].destination);
    assert.deepEqual(rows[3].candidates.map(({ number }) => number), [5, 7]);
    assert.deepEqual(rows[4].candidates.map(({ number }) => number), [8]);
    assert.ok(matchBookmarkTransfer({ items: records, evidence }, { ...scan, complete: false }, pages).every((row) => !row.pageNumber));
    const portable = createBookmarkArchive(records, evidence);
    assert.ok(!JSON.stringify(portable).includes('installation checklist'));
    assert.deepEqual(readBookmarkArchive(JSON.stringify(portable)).evidence, portable.pages);
  } finally { await Promise.all([donor.close(), receiver.close()]); }
});

test('imports the observed PDF24 arrays and rejects bad archive structure and unsafe actions', () => {
  const raw = [
    { title: startupTitle, dest: [2, 'XYZ', 61, 668, 1.25], open: true,
      children: [{ title: ledgerTitle, dest: [3, 'FitR', 50, 181, 400, 700] }] },
    { title: 'Original action', url: 'javascript:0' },
    { title: 'Web URL', type: 'url', dest: [1, 'Fit'], url: 'https://example.com/guide' },
    { title: 'Remote target', dest: [2, 'GoToR', 'remote.pdf'] },
  ];
  const source = readBookmarkArchive(JSON.stringify(raw));
  assert.deepEqual(source.items[0].destination, { kind: 'xyz', x: null, y: null, zoom: 1.25 });
  assert.equal(source.items[1].parentId, 0);
  assert.equal(source.items[1].reviewView, true);
  assert.equal(source.items[2].unsupported, true);
  assert.equal(source.items[3].href, 'https://example.com/guide');
  assert.equal(source.items[3].pageNumber, undefined);
  assert.equal(source.items[4].unsupported, true);
  const cyclic = { ...createBookmarkArchive(records, []), bookmarks: [{ id: 0, parentId: 0, title: 'Cycle' }] };
  assert.throws(() => readBookmarkArchive(JSON.stringify(cyclic)), /invalid/);
  assert.throws(() => readBookmarkArchive('[{"title":"Outline","children":0}]'), /invalid/);
});

test('keeps the selected hierarchy and adds to a matching existing branch by native reference', () => {
  const chosen = retainBookmarkBranches(records, new Set([2]));
  assert.deepEqual(chosen.map(({ id, pageNumber }) => [id, pageNumber]), [[1, undefined], [2, 3]]);
  const page = (objectNumber, index) => ({ index, ref: { kind: 'objectNumber', objectNumber } });
  const pages = [page(40, 0), page(41, 1), page(42, 2)];
  const ref = { kind: 'objectNumber', objectNumber: 99 };
  const existing = [{ title: startupTitle, ref, parent: null, target: { kind: 'goto',
    destination: { ...records[0].destination, page: pages[1].ref } } }];
  const plan = planBookmarkTransfer(records.slice(0, 2), existing, pages);
  assert.equal(plan.kept, 1);
  assert.deepEqual(plan.create.map(({ id, parentId, parentRef }) => [id, parentId, parentRef]), [[2, null, ref]]);
  assert.deepEqual(planBookmarkTransfer(records.slice(0, 2), existing, pages, true).remove, [ref]);
});
