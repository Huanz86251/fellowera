import { caseFold } from '../shared/case-offset.js';
import { normalizeDigits } from '../shared/locale-number.js';

function labelKey(value) { return value.trim().normalize('NFC'); }

function addMatch(index, key, page) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(page);
}

export function indexPageLabels(labels) {
  if (!labels?.some((label, index) => label && label !== String(index + 1))) return null;
  const exact = new Map(), folded = new Map();
  for (const [index, label] of labels.entries()) {
    const key = typeof label === 'string' && labelKey(label);
    if (!key) continue;
    addMatch(exact, key, index + 1);
    addMatch(folded, caseFold(key), index + 1);
  }
  return { labels, exact, folded };
}

export function matchingPdfPageLabels(input, index) {
  const query = labelKey(input);
  return index?.exact.get(query) ?? index?.folded.get(caseFold(query));
}

export function resolvePdfPageTarget(input, index, pages) {
  const query = labelKey(input);
  const digits = normalizeDigits(query);
  const physical = /^#(\d+)$/u.exec(digits);
  if (physical) {
    const page = Number(physical[1]);
    return page >= 1 && page <= pages ? [page] : [];
  }
  const matches = matchingPdfPageLabels(query, index);
  if (matches) return matches;
  const page = /^\d+$/u.test(digits) ? Number(digits) : 0;
  return page >= 1 && page <= pages ? [page] : [];
}
