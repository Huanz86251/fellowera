import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { existingHeadingMatches, headingBookmarkPlan } from '../src/pdf/heading-bookmarks.js';
import { indexPageLabels } from '../src/pdf/page-label-navigation.js';
import { preparePrintedBookmarks, scanPrintedBookmarks } from '../src/pdf/printed-bookmark-source.js';
import { printedContentsRows, printedDestination, printedFolioNumber } from '../src/pdf/printed-bookmarks.js';
import { printedBookmarksFixture } from './pdf-printed-bookmarks-fixture.mjs';

test('recovers two printed pages and limits a native link to its own row', async () => {
  const data = await printedBookmarksFixture();
  const opening = getDocument({ data, verbosity: 0 });
  try {
    const pdf = await opening.promise;
    const reader = {
      page: (number) => pdf.getPage(number),
      links: async (number) => (await (await pdf.getPage(number)).getAnnotations())
        .map((entry) => ({ dest: entry.dest, areas: [entry.rect] })),
      async destination(raw) {
        const destination = typeof raw === 'string' ? await pdf.getDestination(raw) : raw;
        const index = typeof destination[0] === 'number' ? destination[0] : await pdf.getPageIndex(destination[0]);
        return { page: index + 1, destination };
      },
    };
    const labels = indexPageLabels(await pdf.getPageLabels());
    const signal = AbortSignal.timeout(8000);
    const state = await scanPrintedBookmarks(reader, [1, 2, 3, 4], signal, () => {});
    assert.equal(state.failed, 0);
    assert.deepEqual(state.candidates.map(({ title, reference, sourcePage }) => [title, reference, sourcePage]), [
      ['General notes', 'iv', 2], ['1 Station startup', '1', 2], ['1.1 Valves and pressure checks', '2', 2],
      ['2 Archive logs', '1', 2], ['2.1 Closeout', '3–4', 2], ['Appendix A Inspection forms', 'A-1', 3],
      ['Supplemental packets', 'Z-3', 3], ['Appendix B Storage charts', 'A-2', 3],
    ]);
    const rows = state.candidates.map((row) => ({
      ...row, ...printedDestination(row, pdf.numPages, labels, null), checked: true,
    }));
    assert.deepEqual(rows.map((row) => [row.mapping, row.page]), [
      ['label', 4], ['link', 5], ['label', 6], ['ambiguous', undefined], ['label', 8], ['label', 9],
      ['unresolved', undefined], ['label', 10],
    ]);
    assert.deepEqual(rows[3].choices, [5, 7]);
    Object.assign(rows[3], printedDestination({ ...rows[3], pickedPage: 7 }, pdf.numPages, labels, null));
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const [left, bottom, right, top] = page.view;
      return { ref: { kind: 'objectNumber', objectNumber: page.ref.num }, pdfCropBox: { left, bottom, right, top },
        size: { width: right - left, height: top - bottom } };
    }));
    const prepared = await preparePrintedBookmarks(reader, rows, pages, signal, () => {});
    const changes = headingBookmarkPlan(prepared, pages);
    assert.equal(changes.length, 7);
    assert.deepEqual(changes[1].destination, { kind: 'xyz', x: 61, y: 92, zoom: 1.25 });
    assert.equal(changes[2].pageNumber, 6);
    assert.equal(changes[2].parentId, changes[1].id);
    assert.ok(Math.abs(changes[2].destination.x - 117.32) < .001);
    assert.ok(Math.abs(changes[2].destination.y - 614) < .001);
    assert.equal(changes[4].parentId, changes[3].id);
  } finally { await opening.destroy(); }
});

test('uses exact labels first and an explicit offset for unrouted printed decimals', () => {
  const labels = indexPageLabels(['i', 'ii', '1', '2', 'A-1', '1', '3-2', '٤']);
  const find = (reference, offset = null, index = labels) => printedDestination({ reference }, 8, index, offset);
  assert.deepEqual(find('1'), { mapping: 'ambiguous', choices: [3, 6] });
  assert.deepEqual(find('1', 4), { page: 5, mapping: 'offset' });
  assert.deepEqual(find('1', null, null), { mapping: 'unresolved', choices: undefined });
  assert.deepEqual(find('１', -2), { mapping: 'unresolved' });
  assert.deepEqual(find('II'), { page: 2, mapping: 'label' });
  assert.deepEqual(find('A–1', 3), { page: 5, mapping: 'label' });
  assert.deepEqual(find('3-2', 2), { page: 7, mapping: 'label' });
  assert.deepEqual(find('٢–٣', 4), { page: 6, mapping: 'offset' });
  assert.deepEqual(find('٤'), { page: 8, mapping: 'label' });
  assert.equal(printedFolioNumber('۴۲'), 42);
});

test('keeps repeated printed titles when their explicit locations differ', () => {
  const page = { size: { width: 500, height: 600 } };
  const existing = [{ title: 'Controls', pageNumber: 1, ref: { objectNumber: 9 },
    target: { destination: { kind: 'xyz', x: 51, y: 225, zoom: 1.25 } } }];
  const row = (id, destination) => ({ id, source: 'printed', title: 'Controls', page: 1, level: 1, checked: true, destination });
  const entries = [
    row('same view', { kind: 'xyz', x: 51, y: 225, zoom: 1.25 }),
    row('other position', { kind: 'xyz', x: 51, y: 400, zoom: 1.25 }),
    row('other zoom', { kind: 'xyz', x: 51, y: 225, zoom: 2 }),
    row('unresolved geometry'),
  ];
  assert.deepEqual([...existingHeadingMatches(entries, [page], existing).keys()], ['same view']);
  assert.deepEqual(headingBookmarkPlan(entries.slice(0, 3), [page], existing).map(({ id }) => id),
    ['other position', 'other zoom']);
});

test('reads a two-column list in column order and excludes unrelated numeric tables', () => {
  const run = (text, x, right) => ({ text, x, right, size: 10 });
  const line = (y, ...runs) => ({ y, size: 10, runs, text: runs.map(({ text }) => text).join(' ') });
  const view = { width: 600, height: 700,
    convertToPdfPoint: (x, y) => [x, 700 - y], convertToViewportPoint: (x, y) => [x, 700 - y] };
  const table = [
    line(605, run('North readings', 50, 119), run('12', 242, 256), run('South readings', 354, 426), run('44', 501, 515)),
    line(562, run('West readings', 50, 115), run('14', 242, 256), run('East readings', 354, 420), run('56', 501, 515)),
  ];
  assert.deepEqual(printedContentsRows(table, view, view), []);
  const headed = [line(670, run('Contents', 50, 95)), ...table];
  assert.deepEqual(printedContentsRows(headed, view, view).map(({ title }) => title),
    ['North readings', 'West readings', 'South readings', 'East readings']);
});
