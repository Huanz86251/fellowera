import { compressionSizeUnits } from '../compression-target.js';
import { pdfBase } from '../compression-archive.js';
import { normalizeDigits } from '../../shared/locale-number.js';

export function pageRangeNames(name, pageCount) {
  const base = pdfBase(name);
  const digits = String(pageCount).length;
  const format = (page) => String(page).padStart(digits, '0');
  return (first, last) => base + (first === last ? `-page-${format(first)}.pdf` : `-pages-${format(first)}-${format(last)}.pdf`);
}

export function splitAfterPages(name, pageCount, breaks) {
  if (!breaks?.length || breaks.some((page) => !Number.isInteger(page) || page < 1 || page >= pageCount)) return [];
  const ends = [...new Set(breaks)].sort((left, right) => left - right);
  const filename = pageRangeNames(name, pageCount);
  return [...ends, pageCount].map((last, index) => {
    const first = index === 0 ? 1 : ends[index - 1] + 1;
    return { first, last, name: filename(first, last) };
  });
}

export function splitByPageCount(name, pageCount, input) {
  const text = normalizeDigits(input).trim();
  const size = Number(text);
  if (!/^\d+$/u.test(text) || !Number.isSafeInteger(size) || size < 1 || size >= pageCount) return [];
  const breaks = Array.from({ length: Math.ceil(pageCount / size) - 1 }, (_, index) => (index + 1) * size);
  return splitAfterPages(name, pageCount, breaks);
}

export function splitByBookmarks(pageCount, bookmarks, frontTitle) {
  const starts = new Map();
  for (const { pageNumber, title } of bookmarks) {
    if (Number.isInteger(pageNumber) && pageNumber >= 1 && pageNumber <= pageCount && !starts.has(pageNumber)) {
      starts.set(pageNumber, title.trim() || String(pageNumber));
    }
  }
  if (!starts.size) return [];
  if (!starts.has(1)) starts.set(1, frontTitle);
  if (starts.size < 2) return [];
  const chapters = [...starts].sort(([left], [right]) => left - right);
  const digits = Math.max(2, String(chapters.length).length);
  return chapters.map(([first, title], index) => ({
    first,
    last: (chapters[index + 1]?.[0] ?? pageCount + 1) - 1,
    name: `${String(index + 1).padStart(digits, '0')} ${pdfBase(title)}.pdf`,
  }));
}

export const splitSizeUnits = compressionSizeUnits;
// Keep explicit legacy units valid for callers, never reinterpret an old cap.
const acceptedSizeUnits = { ...splitSizeUnits, KiB: 1024, MiB: 1024 ** 2 };

export function splitSizeLimit(input, unit, decimal = '.') {
  const text = normalizeDigits(input).trim().replaceAll(decimal, '.').replaceAll('٫', '.');
  if (!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/u.test(text) || !Object.hasOwn(acceptedSizeUnits, unit)) return 0;
  const [whole, fraction = ''] = text.split('.');
  const factor = acceptedSizeUnits[unit];
  if (unit === 'B' && fraction) return 0;
  const bytes = Number(whole) * factor + Math.floor(Number(fraction.padEnd(3, '0')) * factor / 1000);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
}

export class PageSizeLimitError extends Error {
  constructor(page, bytes) {
    super(`Page ${page} on its own requires ${bytes} bytes.`);
    this.page = page;
    this.bytes = bytes;
  }
}

export async function* fitPageGroups(pageCount, limit, sourceBytes, copy, signal) {
  let width = sourceBytes > 0 ? Math.max(1, Math.min(pageCount, Math.round(pageCount * (limit / sourceBytes)))) : 1;
  for (let first = 1; first <= pageCount;) {
    let lastFit = first - 1;
    let firstTooLarge = pageCount + 1;
    let last = Math.min(pageCount, first + width - 1);
    let result;
    // The probe order estimates a useful boundary. Only a measured fitting copy can be emitted.
    while (lastFit + 1 < firstTooLarge) {
      signal.throwIfAborted();
      const candidate = await copy(first, last);
      signal.throwIfAborted();
      const bytes = candidate.bytes.byteLength;
      if (bytes <= limit) {
        result = candidate;
        lastFit = last;
      } else {
        if (last === first) {
          // Preserving a bookmark can rewrite the pair into a smaller PDF than the single page.
          const next = first + 1;
          if (next <= pageCount && next < firstTooLarge) {
            const pair = await copy(first, next);
            signal.throwIfAborted();
            if (pair.bytes.byteLength <= limit) {
              result = pair;
              lastFit = next;
              break;
            }
          }
          throw new PageSizeLimitError(first, bytes);
        }
        firstTooLarge = last;
      }
      last = firstTooLarge === pageCount + 1 ? Math.min(pageCount, first + 2 * (lastFit - first + 1) - 1) :
        Math.floor((lastFit + firstTooLarge) / 2);
    }
    yield { first, last: lastFit, result };
    width = lastFit - first + 1;
    first = lastFit + 1;
  }
}
