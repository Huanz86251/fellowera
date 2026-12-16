import { bookmarkTitleKeys, bookmarkTitleLocations, headingCountLimit } from './heading-bookmarks.js';
import { readBookmarkGeometry } from './heading-scan.js';
import { linkedBookmarkView, printedBookmarkCandidates, printedContentsRows, printedPageRowLimit, printedRowLink } from './printed-bookmarks.js';

export async function scanPrintedBookmarks(reader, numbers, signal, progress) {
  const entries = [];
  let empty = 0, failed = 0, limited = false;
  let lastContentsPage;
  for (const number of numbers) {
    signal.throwIfAborted();
    progress(number);
    let page;
    try {
      page = await reader.page(number);
      const { lines, view, unrotated, hasText, limited: partial } = await readBookmarkGeometry(page, signal, true);
      empty += Number(!hasText);
      const rows = printedContentsRows(lines, view, unrotated, number === lastContentsPage + 1);
      if (rows.length) {
        lastContentsPage = number;
        const links = await reader.links(number).catch(() => []);
        for (const row of rows) {
          signal.throwIfAborted();
          const dest = printedRowLink(row, links, view);
          const sourceLink = dest ? await reader.destination(dest).catch(() => undefined) : undefined;
          entries.push({ ...row, sourcePage: number, sourceTitle: row.title, sourceLink });
        }
      }
      limited ||= partial || rows.length >= printedPageRowLimit || entries.length > headingCountLimit;
      if (entries.length >= headingCountLimit) break;
    } catch {
      signal.throwIfAborted();
      failed++;
    } finally {
      page?.cleanup();
    }
  }
  return { candidates: printedBookmarkCandidates(entries), empty, failed, limited, total: numbers.length };
}

export async function readPrintedTargets(reader, pageNumber, entries, signal) {
  const page = await reader.page(pageNumber);
  try {
    const { lines, view, unrotated, limited } = await readBookmarkGeometry(page, signal);
    signal.throwIfAborted();
    return limited ? new Map() : bookmarkTitleLocations(lines, view, unrotated, bookmarkTitleKeys(entries));
  } finally {
    page.cleanup();
  }
}

export async function preparePrintedBookmarks(reader, entries, pages, signal, progress) {
  const byPage = new Map();
  const geometry = new Map();
  const ready = entries.map((entry) => {
    if (!entry.page) return { ...entry, checked: false };
    if (entry.anchor) return entry;
    const destination = entry.destination ?? linkedBookmarkView(entry, pages[entry.page - 1]);
    if (destination) return { ...entry, destination };
    if (entry.checked) {
      const group = byPage.get(entry.page);
      if (group) group.push(entry);
      else byPage.set(entry.page, [entry]);
    }
    return { ...entry, destination: { kind: 'fit' } };
  });
  for (const [page, group] of byPage) {
    signal.throwIfAborted();
    progress(page, byPage.size);
    const found = await readPrintedTargets(reader, page, group, signal).catch(() => new Map());
    signal.throwIfAborted();
    for (const [id, location] of found) if (location) geometry.set(id, location);
  }
  return ready.map((entry) => geometry.has(entry.id) ? { ...entry, ...geometry.get(entry.id) } : entry);
}
