import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { createFindNavigation, crossesFindColumn } from '../src/pdf/edit/find-navigation.js';

const signal = new AbortController().signal;
const page = (page, length) => Array.from({ length }, (_, line) => ({ page, line }));

function fixture(batches) {
  const reads = [];
  const find = createFindNavigation(async (cursor = '0') => {
    reads.push(cursor);
    const index = Number(cursor);
    return {
      matches: batches[index], pagesSearched: 48 * (index + 1),
      nextCursor: index + 1 < batches.length ? String(index + 1) : null,
    };
  }, Object.is);
  return { reads, move: (current, direction = 1, byPage = false) => find({ current, direction, byPage }, signal) };
}

test('distinguishes same-line gutters in either direction from an ordinary wrap on rotated paper', () => {
  for (const angle of [0, Math.PI / 2, Math.PI, -.32]) {
    const point = (x, y) => ({
      x: 15 + x * Math.cos(angle) - y * Math.sin(angle), y: 260 + x * Math.sin(angle) + y * Math.cos(angle),
    });
    const segment = (x, y) => ({ quad: {
      upperLeft: point(x, y), upperRight: point(x + 35, y),
      lowerLeft: point(x, y + 16), lowerRight: point(x + 35, y + 16),
    } });
    const left = segment(0, 0), right = segment(320, 1);
    assert.equal(crossesFindColumn([left, right]), true);
    assert.equal(crossesFindColumn([right, left]), true);
    assert.equal(crossesFindColumn([right, segment(0, 19)]), false);
    assert.equal(crossesFindColumn([left, segment(55, 0)]), false);
  }
});

test('continues through empty batches, revisits evicted geometry and wraps at the real end', async () => {
  const { move, reads } = fixture([page(1, 250), page(49, 250), [], [], page(193, 50)]);
  const first = await move();
  assert.equal(first.count, 500);
  assert.equal(first.partial, true);
  assert.deepEqual(reads, ['0', '1']);
  const next = await move(499);
  assert.equal(next.index, 500);
  assert.equal(next.count, 550);
  assert.equal(next.partial, false);
  assert.deepEqual(next.match, { page: 193, line: 0 });
  assert.deepEqual((await move(500, -1)).match, { page: 49, line: 249 });
  assert.deepEqual((await move(549)).match, { page: 1, line: 0 });
  assert.deepEqual(reads, ['0', '1', '2', '3', '4', '0']);
  assert.deepEqual((await move(0, -1)).match, { page: 193, line: 49 });
});

test('moves to the first later or last earlier occurrence across pages without matches', async () => {
  const { move, reads } = fixture([page(1, 700), [], [...page(100, 3), ...page(101, 30)]]);
  const first = await move();
  assert.equal(first.count, 700);
  assert.deepEqual(reads, ['0']);
  assert.equal((await move(23, 1, true)).index, 700);
  assert.equal((await move(700, 1, true)).index, 703);
  assert.equal((await move(705, -1, true)).index, 702);
  assert.equal((await move(701, -1, true)).index, 699);
  assert.equal((await move(24, -1, true)).index, 732);
  assert.equal((await move(704, 1, true)).index, 0);
});

test('backward entry reaches the true last hit and sparse forward entry waits for a first match', async () => {
  const batches = [...Array(250).fill([]), page(12001, 1), page(12050, 2)];
  const back = await fixture(batches).move(undefined, -1);
  assert.deepEqual(back.match, { page: 12050, line: 1 });
  assert.equal(back.index, 2);
  const first = await fixture(batches).move();
  assert.equal(first.count, 1);
  assert.equal(first.partial, true);
  assert.deepEqual(await fixture([[], [], []]).move(), { count: 0 });
  const only = await fixture([page(1, 601)]).move(undefined, -1);
  assert.equal(only.morePages, false);
  assert.equal(only.index, 600);
});

test('rejects a stalled cursor and discards an answer delivered after cancellation', async () => {
  const stalled = createFindNavigation(async () => ({ matches: [], nextCursor: 'x', pagesSearched: 0 }), Object.is);
  await assert.rejects(stalled({ direction: 1 }, signal), /did not advance/);
  const controller = new AbortController();
  let reads = 0;
  const find = createFindNavigation(async () => ({
    matches: page(++reads, 1), pagesSearched: 1, nextCursor: null,
  }), Object.is);
  const pending = find({ direction: 1 }, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual((await find({ direction: 1 }, signal)).match, { page: 2, line: 0 });
});

test('translates both matching-page controls in each locale dictionary', async () => {
  const directory = new URL('../src/app/locales/', import.meta.url);
  const locales = (await readdir(directory)).filter((name) => name.endsWith('.json'));
  assert.ok(locales.length >= 28);
  for (const locale of locales) {
    const { messages } = JSON.parse(await readFile(new URL(locale, directory), 'utf8'));
    const labels = ['Previous matching page', 'Next matching page'].map((key) => messages[key]?.trim());
    assert.ok(labels.every(Boolean), locale);
    assert.notEqual(labels[0], labels[1], locale);
  }
});
