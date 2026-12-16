import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { existingHeadingMatches, headingBookmarkPlan, headingLevel, finishHeadingCandidates, pageHeadingCandidates } from '../src/pdf/heading-bookmarks.js';
import { pageRunLimit, pageTextLimit, readingProjection } from '../src/pdf/layout.js';
import { markedOccurrence, markedText, readMarkedPageText } from '../src/pdf/marked-content.js';
import { taggedPageOrder } from '../src/pdf/preflight-reading.js';
import { headingChapterTitles, headingFixture, headingSubtitles, rotatedHeadingAnchor } from './pdf-heading-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

async function scan(bytes) {
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const pages = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const viewPage = await pdf.getPage(page);
      const view = viewPage.getViewport({ scale: 1 });
      const unrotated = viewPage.getViewport({ scale: 1, rotation: 0 });
      const { items, styles } = await viewPage.getTextContent({ includeMarkedContent: true });
      const tree = await viewPage.getStructTree();
      pages.push({ page, ...pageHeadingCandidates({ tree, items, styles, view, unrotated, project: (item) => readingProjection(view, item) }),
        tags: taggedPageOrder(tree, items), unrotated });
    }
    return { ...finishHeadingCandidates(pages), pages };
  } finally { await loading.destroy(); }
}

test('uses page number hierarchies and a rotated CropBox without bookmark noise', async () => {
  const { candidates, pages } = await scan(await headingFixture());
  assert.deepEqual(candidates.map(({ title }) => title), headingChapterTitles.flatMap((title, index) => [title, headingSubtitles[index]]));
  assert.deepEqual(candidates.map(({ level }) => level), [1, 2, 1, 2, 1, 2]);
  const { anchor } = candidates[2];
  const rotated = pages[1].unrotated;
  const point = rotated.convertToPdfPoint(anchor.x * rotated.width, anchor.y * rotated.height);
  assert.ok(point.every((value, index) => Math.abs(value - rotatedHeadingAnchor[index]) < .01), String(point));
  assert.equal(headingLevel('第十二章 检验记录'), 1);
  assert.equal(headingLevel('（二）巡检数据'), 2);
  assert.equal(headingLevel('5.1.2 记录'), 3);
});

test('uses resolved native heading roles without joining reused form markers', async () => {
  const { candidates, pages } = await scan(await taggedPagesPdf('Native chapter', { pageCount: 3 }));
  assert.deepEqual(candidates.map(({ source, title }) => [source, title]), [
    ['tag', 'Native chapter page 1'], ['tag', 'Native chapter page 2'], ['tag', 'Native chapter page 3'],
  ]);
  const native = JSON.stringify(pages[2].tags);
  assert.match(native, /Native chapter page 3/u);
  assert.doesNotMatch(native, /Native chapter page 3 Nested chart label/u);
});

test('withholds ambiguous same-role occurrences and excludes nested artifacts', () => {
  const mark = (id, tag) => ({ type: 'beginMarkedContentProps', id, tag });
  const end = { type: 'endMarkedContent' };
  const items = [mark('id', 'H1'), { str: 'Real heading' }, end, mark('id', 'H1'), { str: 'Other stream' }, end,
    mark('outer', 'Artifact'), mark('inner', 'H1'), { str: 'Do not include' }, end, end];
  const { occurrences, visible } = markedText(items);
  assert.equal(markedOccurrence(occurrences, 'id', 'H1'), undefined);
  assert.equal(occurrences.has('inner'), false);
  assert.deepEqual(visible.map(({ str }) => str), ['Real heading', 'Other stream']);
});

test('keeps existing roots and never attaches an omitted chapter’s children to the previous chapter', () => {
  const page = { size: { width: 200, height: 300 } };
  const anchor = { x: .2, y: .4 };
  const entries = [
    { id: '1', page: 1, title: 'Chapter One', anchor, level: 1 },
    { id: '2', page: 1, title: 'Section one', anchor, level: 2 },
    { id: '3', page: 2, title: 'Chapter Two', anchor, level: 1, checked: false },
    { id: '4', page: 2, title: 'Section two', anchor, level: 2 },
    { id: '5', page: 2, title: 'Section details', anchor, level: 3 },
  ];
  const ref = { kind: 'objectNumber', objectNumber: 9 };
  const plan = headingBookmarkPlan(entries, [page, page], [{ title: 'CHAPTER ONE', pageNumber: 1, ref }]);
  assert.deepEqual(plan.map(({ id, parentId, parentRef }) => [id, parentId, parentRef]), [
    ['2', null, ref], ['4', null, undefined], ['5', '4', undefined],
  ]);
  assert.deepEqual(plan[2].destination, { kind: 'xyz', x: 40, y: 120, zoom: null });
});

test('matches an existing bookmark to the correct occurrence of a repeated caption by position', () => {
  const page = { size: { width: 500, height: 700 }, rotation: 90 };
  const entries = [
    { id: 'first', title: 'Verification', page: 1, box: { x: .2, y: .15, width: .06, height: .26 } },
    { id: 'second', title: 'Verification', page: 1, box: { x: .64, y: .15, width: .06, height: .26 } },
  ];
  const ref = { kind: 'objectNumber', objectNumber: 9 };
  const existing = { title: 'Verification', pageNumber: 1, ref };
  assert.deepEqual([...existingHeadingMatches(entries, [page], [existing])], []);
  const point = { ...existing, target: { destination: { kind: 'xyz', x: 123, y: 110 } } };
  assert.deepEqual([...existingHeadingMatches(entries, [page], [point])], [['first', ref]]);
  const wide = { ...existing, target: { destination: { kind: 'fitR', x: 90, y: 100, width: 280, height: 205 } } };
  assert.deepEqual([...existingHeadingMatches(entries, [page], [wide])], []);
});

test('stops an in-flight marked-text stream and cancels pages that reach the reading budget', async () => {
  let canceled = false;
  const controller = new AbortController();
  const waiting = { streamTextContent: () => new ReadableStream({ cancel: () => { canceled = true; } }) };
  const pending = readMarkedPageText(waiting, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(canceled, true);
  const tooLarge = { streamTextContent: () => new ReadableStream({
    start: (stream) => stream.enqueue({ items: [{ str: 'a'.repeat(350001) }], styles: {} }),
    cancel: (reason) => { canceled = reason instanceof Error; },
  }) };
  canceled = false;
  const result = await readMarkedPageText(tooLarge, AbortSignal.timeout(1000));
  assert.equal(result.limited, true);
  assert.deepEqual(result.items, []);
  assert.equal(canceled, true);
});

test('marked streams balance selectable runs separately from raw separators', async () => {
  const glyph = { str: 'A' };
  const separator = { str: ' ' };
  const end = { str: '', hasEOL: true };
  const exact = [...new Array(pageRunLimit).fill([glyph, separator]).flat(), end];
  const read = (items) => readMarkedPageText({ streamTextContent: () => new ReadableStream({
    start(stream) {
      stream.enqueue({ items, styles: {} });
      stream.close();
    },
  }) }, AbortSignal.timeout(1000));

  const complete = await read(exact);
  assert.equal(complete.limited, false);
  assert.deepEqual(complete.items, exact);
  const over = await read([...exact, { str: 'Over limit' }]);
  assert.equal(over.limited, true);
  assert.deepEqual(over.items, exact);
  assert.equal((await read([{ str: ' '.repeat(pageTextLimit + 1) }])).limited, true);
  const metadataLimit = await read(new Array(pageRunLimit * 3 + 1).fill(end));
  assert.equal(metadataLimit.items.length, pageRunLimit * 3);
  assert.equal(metadataLimit.limited, true);
});
