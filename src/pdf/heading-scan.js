import { finishHeadingCandidates, pageHeadingCandidates } from './heading-bookmarks.js';
import { readingLayout, readingProjection } from './layout.js';
import { markedText, readMarkedPageText } from './marked-content.js';

export async function readBookmarkGeometry(page, signal, retainRuns = false) {
  const text = await readMarkedPageText(page, signal);
  const { visible } = markedText(text.items);
  const view = page.getViewport({ scale: 1 });
  const unrotated = page.getViewport({ scale: 1, rotation: 0 });
  const { lines = [], truncated } = readingLayout(visible, view.width, (item) => readingProjection(view, item), {
    retainGeometry: true, retainRuns, detectColumns: !retainRuns,
  });
  return { lines, view, unrotated, limited: text.limited || truncated, hasText: visible.length > 0 };
}

export async function scanHeadingPages(reader, numbers, signal, progress) {
  const pages = [];
  let empty = 0;
  let failed = 0;
  let limited = false;
  for (const number of numbers) {
    signal.throwIfAborted();
    progress(number);
    let page;
    try {
      page = await reader.page(number);
      const { items, styles, limited: textLimited } = await readMarkedPageText(page, signal);
      signal.throwIfAborted();
      const tree = await page.getStructTree().catch(() => null);
      signal.throwIfAborted();
      const view = page.getViewport({ scale: 1 });
      const unrotated = page.getViewport({ scale: 1, rotation: 0 });
      if (![view.width, view.height, unrotated.width, unrotated.height].every((value) => Number.isFinite(value) && value > 0)) {
        throw new Error('The page has no readable bounds.');
      }
      const result = pageHeadingCandidates({ tree, items, styles, view, unrotated, project: (item) => readingProjection(view, item) });
      empty += Number(!result.hasText);
      limited ||= result.limited || textLimited;
      pages.push({ page: number, candidates: result.candidates });
    } catch {
      signal.throwIfAborted();
      failed++;
    } finally {
      page?.cleanup();
    }
  }
  const result = finishHeadingCandidates(pages);
  return { candidates: result.candidates, empty, failed, limited: limited || result.limited, total: numbers.length };
}
