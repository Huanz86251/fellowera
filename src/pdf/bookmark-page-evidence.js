import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { bookmarkTitleKeys, bookmarkTitleLocations } from './heading-bookmarks.js';
import { readBookmarkGeometry } from './heading-scan.js';
import { normalizeRevisionText } from './revision-diff.js';

export const bookmarkTargetPageLimit = 500;
const hash = (value) => bytesToHex(sha256(utf8ToBytes(value)));
const precision = (value) => Math.round(value * 100);
const boundedText = 65_000;
const boundedLocations = 30_000;

export async function scanBookmarkPages(reader, numbers, items, signal, progress, { allPages, labels } = {}) {
  const titles = items.length ? bookmarkTitleKeys(items) : null;
  const pages = [];
  let count = 0, limited = 0;
  const inventory = labels ?? await reader.pageLabels().catch(() => null);
  for (const number of numbers) {
    signal.throwIfAborted();
    let page;
    let summary = { number, label: inventory?.[number - 1], locations: new Map() };
    try {
      page = await reader.page(number);
      const { lines, view, unrotated, limited: extractionLimited } = await readBookmarkGeometry(page, signal);
      const wording = normalizeRevisionText(lines.map(({ text }) => text).join(' '));
      if (extractionLimited || wording.length > boundedText || count >= boundedLocations) limited++;
      else {
        const textKey = /[\p{L}\p{N}].{18}[\p{L}\p{N}]/u.test(wording) ? hash(wording) : undefined;
        const layoutKey = textKey && hash(JSON.stringify([page.view.map(precision), view.rotation, view.userUnit,
          lines.map(({ x, y, right, size, text }) => [precision(x), precision(y), precision(right), precision(size), text])]));
        const locations = titles ? bookmarkTitleLocations(lines, view, unrotated, titles) : new Map();
        count += locations.size;
        summary = { ...summary, textKey, layoutKey, locations };
      }
    } catch {
      signal.throwIfAborted();
      limited++;
    } finally { page?.cleanup(); }
    pages.push(summary);
    progress?.(number);
  }
  signal.throwIfAborted();
  return { pages, limited, complete: allPages === numbers.length && limited === 0 };
}
