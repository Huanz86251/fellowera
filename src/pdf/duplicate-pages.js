import { visualSimilarity } from './revision-diff.js';

export const duplicatePageLimit = 1200;

function groupsBy(rows, key) {
  const buckets = new Map();
  for (const row of rows) {
    const value = key(row);
    if (value == null) continue;
    if (!buckets.has(value)) buckets.set(value, []);
    buckets.get(value).push(row);
  }
  return [...buckets.values()].filter((group) => group.length > 1);
}

const copyKey = (row) => JSON.stringify([row.geometry, row.textKey, row.visual.key]);

export function duplicateCandidates(rows) {
  return groupsBy(rows, (row) => row.visual && copyKey(row)).flat();
}

function similarScanPairs(rows) {
  const pairs = [];
  const buckets = groupsBy(rows, (row) => JSON.stringify([row.geometry, row.textKey]));
  for (const bucket of buckets) {
    const used = new Set();
    for (const [index, first] of bucket.entries()) {
      if (used.has(first.page)) continue;
      let closest = null;
      let bestScore = .94;
      for (let next = index + 1; next < bucket.length; next++) {
        const second = bucket[next];
        if (used.has(second.page)) continue;
        const score = visualSimilarity(first.visual, second.visual);
        if (score >= bestScore) { closest = second; bestScore = score; }
      }
      if (closest) {
        used.add(closest.page);
        pairs.push([first, closest]);
      }
    }
  }
  return pairs;
}

export function repeatedPageGroups(rows) {
  const ordered = [...rows].sort((a, b) => a.page - b.page);
  const exact = groupsBy(ordered, (row) => row.confirmed && JSON.stringify([copyKey(row), row.confirmed]));
  const matched = new Set(exact.flat().map(({ page }) => page));
  const similar = similarScanPairs(ordered.filter((row) => row.scan && !row.failed && !matched.has(row.page)));
  const summarize = (pages, kind) => ({ kind, id: kind + '-' + pages[0].page,
    pages: pages.map(({ page, protection }) => ({ page, protection })) });
  return { groups: [...exact.map((pages) => summarize(pages, 'matching')), ...similar.map((pages) => summarize(pages, 'similar'))]
    .sort((a, b) => a.pages[0].page - b.pages[0].page),
  unchecked: ordered.filter(({ failed }) => failed).map(({ page }) => page) };
}

export function keepPageCopy(group, page, checked) {
  const next = new Set(checked);
  for (const row of group.pages) {
    if (row.protection || row.page === page) next.delete(row.page);
    else next.add(row.page);
  }
  return next;
}

export function suggestDuplicateRemovals(groups, order) {
  const checked = new Set();
  for (const { kind, pages } of groups) {
    if (kind !== 'matching') continue;
    const protectedCopies = pages.some(({ protection }) => protection);
    const preferred = order === 'last' ? pages.at(-1) : pages[0];
    for (const row of pages) {
      if (!row.protection && (protectedCopies || row !== preferred)) checked.add(row.page);
    }
  }
  return checked;
}
