import { caseFold } from '../shared/case-offset.js';
import { normalizeDigits } from '../shared/locale-number.js';
import { normalizeRevisionOcrText } from './revision-diff.js';

export const revisionSourcePages = (row, side) => row.sources?.[side] ?? (row[side] ? [row[side]] : []);

export function revisionOcrNotes(row) {
  return ['earlier', 'revised'].flatMap((side) => (row.recognition?.[side] ?? [{ page: row[side], ocr: row.ocr?.[side] }])
    .flatMap(({ page, ocr }) => ocr ? [{ side, page, status: ocr.low ? 'low' : ocr.fallback ? 'fallback' : ocr.status }] : []));
}

export const revisionOcrNeedsReview = (row) => revisionOcrNotes(row).some(({ status }) => status !== 'recognized');
export const revisionPageChanged = (row) => !row.sources && (!row.earlier || !row.revised || row.reordered);
export const hasRevisionChanges = (row) => revisionPageChanged(row) || row.text?.total > 0 || row.appearance?.total > 0;
export const revisionNeedsReview = (row) => row.method === 'position' || row.textPartial || row.textUnavailable ||
  row.appearanceUnavailable || row.noVisualCheck || revisionOcrNeedsReview(row);

// An empty query or a physical page match includes every recorded edit on the row.
function matchingEditIndices(row, query) {
  if (!query) return null;
  const pageQuery = normalizeDigits(query);
  if (['earlier', 'revised'].some((side) => revisionSourcePages(row, side).some((number) => String(number) === pageQuery))) return null;
  const normalizeSpacing = row.sources || revisionOcrNotes(row).some(({ status }) => status === 'recognized' || status === 'low');
  const needle = caseFold(normalizeSpacing ? normalizeRevisionOcrText(query) : query);
  const indices = [];
  row.text?.changes.forEach(({ lead, before, after, tail, revisedLead, revisedTail }, index) => {
    const excerpts = [lead + before + tail, (revisedLead ?? lead) + after + (revisedTail ?? tail)];
    if (excerpts.some((excerpt) => caseFold(excerpt).includes(needle))) indices.push(index);
  });
  return indices;
}

export function revisionMatches(row, query) {
  const matching = matchingEditIndices(row, query);
  return matching === null || matching.length > 0;
}

export function reviewItems(row, filter, query = '') {
  const matching = matchingEditIndices(row, query);
  if (matching?.length === 0) return [];
  if (filter === 'pages') return row.sources ? [] : [{ kind: 'page', index: 0 }];
  const items = [];
  if (filter === 'changes' || filter === 'text') row.text?.changes.forEach((_, index) => {
    if (!matching || matching.includes(index)) items.push({ kind: 'text', index });
  });
  if (filter === 'changes' || filter === 'appearance') {
    if (row.appearance?.resized) items.push({ kind: 'size', index: 0 });
    row.appearance?.regions.forEach((_, index) => items.push({ kind: 'visual', index }));
  }
  if ((filter === 'changes' || filter === 'order') && revisionPageChanged(row)) items.push({ kind: 'order', index: 0 });
  if (filter === 'review' && revisionNeedsReview(row)) items.push({ kind: 'review', index: 0 });
  return items;
}

export function reportFindings(pairs, { scope, filter, query, textAllowed }) {
  const kind = scope === 'all' ? 'all' : filter;
  const includesReview = kind === 'all' || kind === 'pages' || kind === 'review';
  const search = scope === 'filtered' ? query.trim() : '';
  return pairs.flatMap((pair) => {
    if (pair.sources && (!textAllowed || kind === 'pages')) return [];
    const matching = matchingEditIndices(pair, search);
    if (matching?.length === 0) return [];
    const combined = kind === 'all' || kind === 'changes' || kind === 'pages';
    let text = textAllowed && (combined || kind === 'text') && pair.text?.total ? pair.text : null;
    if (text && matching && matching.length !== text.total && (kind === 'text' || kind === 'changes')) {
      text = { ...text, total: matching.length, changes: matching.map((index) => pair.text.changes[index]) };
    }
    const appearance = (combined || kind === 'appearance') && pair.appearance?.total ? pair.appearance : null;
    const order = revisionPageChanged(pair) && (combined || kind === 'order') ?
      !pair.earlier ? 'added' : !pair.revised ? 'removed' : pair.reordered ? 'reordered' : null : null;
    if (!text && !appearance && !order && !(includesReview && revisionNeedsReview(pair))) return [];
    return [{
      earlier: pair.earlier, revised: pair.revised, text, appearance, order,
      checkPair: pair.method === 'position', partialText: Boolean(textAllowed && (pair.textPartial || pair.textUnavailable)),
      incompleteAppearance: Boolean(pair.appearanceUnavailable), noVisualCheck: Boolean(pair.noVisualCheck),
      ocr: textAllowed ? pair.ocr : null,
      ...(pair.sources && { sources: pair.sources, recognition: pair.recognition }),
    }];
  });
}

export function pageRangeText(pages, format = String) {
  const ranges = [];
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i];
    while (pages[i + 1] === pages[i] + 1) i++;
    ranges.push(first === pages[i] ? format(first) : format(first) + '-' + format(pages[i]));
  }
  return ranges.join(', ');
}
