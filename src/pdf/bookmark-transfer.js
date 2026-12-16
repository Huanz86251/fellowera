import { portableBookmarkView } from './bookmark-archive.js';
import { sourceBookmarks } from './bookmarks.js';
import { headingPagePoint } from './heading-bookmarks.js';
import { indexPageLabels, matchingPdfPageLabels } from './page-label-navigation.js';
import { uniqueRevisionMatches } from './revision-diff.js';

export function transferredBookmarkView(entry, location, page, preserveLayout = false) {
  const view = portableBookmarkView(entry.destination);
  if (preserveLayout && view) return view;
  if (view?.kind === 'fit' || view?.kind === 'fitB') return view;
  if (location && view?.kind === 'xyz') {
    return { kind: 'xyz', ...headingPagePoint(location, page, 'anchor'), zoom: view.zoom };
  }
  if (location && !view) return { kind: 'xyz', ...headingPagePoint(location, page, 'anchor'), zoom: null };
  return { kind: 'fit' };
}

export function matchBookmarkTransfer({ items, evidence }, scan, pages) {
  const labels = indexPageLabels(pages.map(({ label }) => label));
  const oldPages = new Map(evidence.map((page) => [page.number, page]));
  const unique = new Map(uniqueRevisionMatches(evidence, scan.pages, (page) => page.textKey)
    .map(([original, match]) => [original.number, match]));
  const locations = new Map();
  for (const page of scan.pages) {
    for (const [id, location] of page.locations) {
      if (!locations.has(id)) locations.set(id, []);
      locations.get(id).push({ number: page.number, location });
    }
  }

  return items.map((entry) => {
    const original = oldPages.get(entry.pageNumber);
    const row = { ...entry, sourcePage: entry.pageNumber, sourceLabel: original?.label, pageNumber: undefined, destination: undefined };
    if (entry.unsupported) return { ...row, status: 'unsupported' };
    if (entry.href) return { ...row, status: 'external' };
    if (!entry.pageNumber) return { ...row, status: 'section' };
    const matchingPage = unique.get(entry.pageNumber);
    const titles = locations.get(entry.id) ?? [];
    if (matchingPage) {
      const location = matchingPage.locations.get(entry.id);
      const identicalLayout = Boolean(original?.layoutKey && original.layoutKey === matchingPage.layoutKey);
      const destination = transferredBookmarkView(entry, location, pages[matchingPage.number - 1], identicalLayout);
      const kind = entry.destination.kind;
      const needsView = entry.reviewView || !identicalLayout && kind !== 'fit' && kind !== 'fitB' && !(kind === 'xyz' && location);
      const resolved = !needsView && scan.complete;
      return { ...row, status: identicalLayout ? 'layout' : needsView ? 'review-view' : 'page-text',
        candidates: [{ number: matchingPage.number, location, destination }],
        pageNumber: resolved ? matchingPage.number : undefined, destination: resolved ? destination : undefined };
    }
    if (titles.length) {
      const candidates = titles.map(({ number, location }) => ({ number, location,
        destination: transferredBookmarkView(entry, location, pages[number - 1]) }));
      const [first] = candidates;
      const resolved = !entry.reviewView && scan.complete && candidates.length === 1 && first.location &&
        (entry.destination.kind === 'fit' || entry.destination.kind === 'fitB' || entry.destination.kind === 'xyz');
      return { ...row, status: candidates.length === 1 && first.location ? entry.reviewView ? 'review-view' : 'title' : 'ambiguous',
        candidates, pageNumber: resolved ? first.number : undefined, destination: resolved ? first.destination : undefined };
    }
    const logical = original?.label && matchingPdfPageLabels(original.label, labels);
    const physical = pages[entry.pageNumber - 1] ? [entry.pageNumber] : [];
    const choices = logical ?? physical;
    if (!choices.length) return { ...row, status: 'missing', candidates: [] };
    const view = transferredBookmarkView(entry);
    return { ...row, status: logical ? 'review-label' : 'review-number', candidates: choices.map((number) => ({ number, destination: view })) };
  });
}

export function retainBookmarkBranches(items, included) {
  const keep = new Set(included), selected = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (!keep.has(item.id)) continue;
    if (item.parentId !== null) keep.add(item.parentId);
    selected.push(included.has(item.id) ? item : { ...item, href: undefined, pageNumber: undefined, destination: undefined });
  }
  return selected.reverse();
}

function duplicateKey(entry) {
  const view = portableBookmarkView(entry.destination);
  const stableView = view && Object.values(view).map((value) => typeof value === 'number' ? Math.round(value * 1000) : value);
  return JSON.stringify([entry.title, entry.pageNumber, entry.href, Boolean(entry.bold), Boolean(entry.italic),
    entry.color?.toLowerCase() ?? null, stableView]);
}

export function planBookmarkTransfer(items, existing, pages, replace = false) {
  if (replace) return { create: items, remove: existing.filter((item) => item.parent == null).map(({ ref }) => ref), kept: 0 };
  const existingKeys = new Map();
  for (const item of sourceBookmarks(existing, pages, { describeUnsupported: true })) {
    if (item.unsupported) continue;
    const key = JSON.stringify([item.parentId, duplicateKey(item)]);
    existingKeys.set(key, existingKeys.has(key) ? undefined : item.id);
  }
  const reused = new Map(), consumed = new Set(), create = [];
  for (const item of items) {
    const parent = item.parentId === null ? null : reused.get(item.parentId);
    const id = parent !== undefined ? existingKeys.get(JSON.stringify([parent, duplicateKey(item)])) : undefined;
    if (id !== undefined && !consumed.has(id)) {
      consumed.add(id);
      reused.set(item.id, id);
    } else {
      create.push({ ...item, parentRef: parent != null ? { kind: 'objectNumber', objectNumber: parent } : undefined,
        parentId: parent !== undefined ? null : item.parentId });
    }
  }
  return { create, remove: [], kept: reused.size };
}
