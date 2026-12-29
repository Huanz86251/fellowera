import { normalizeRevisionOcrText, revisionContext, revisionTextReadable, revisionTokenChanges, tokenizeRevisionText } from './revision-diff.js';

const characterLimit = 2_500_000;
const findingLimit = 1600;
const anchorWidth = 8;
const hashBase = 16777619;
const anchorPower = Array.from({ length: anchorWidth }).reduce((value) => Math.imul(value, hashBase), 1);
const hanStart = /^[\p{Script=Han}，。；：！？、（）「」《》]/u;
const hanEnd = /[\p{Script=Han}，。；：！？、（）「」《》]$/u;

function buildSource(pages) {
  const chunks = [];
  const spans = [];
  const unreadable = [];
  const gapOffsets = [];
  let length = 0;
  for (const page of pages) {
    const readable = revisionTextReadable(page) && !page.partial && (page.sourceText !== false || page.ocr?.status === 'recognized');
    const wording = readable ? normalizeRevisionOcrText(page.text) : '';
    if (chunks.length && !(hanEnd.test(chunks.at(-1)) && hanStart.test(wording))) {
      chunks.push(' ');
      length++;
    }
    if (wording) {
      chunks.push(wording);
      spans.push({ page, start: length, end: length + wording.length });
      length += wording.length;
    } else {
      unreadable.push(page.number);
      gapOffsets.push(length++);
      chunks.push('\u0000');
    }
    if (length > characterLimit) return { limited: true, unreadable };
  }
  return { text: chunks.join(''), spans, unreadable, gapOffsets };
}

function indexSource(source) {
  const tokens = tokenizeRevisionText(source.text);
  const offsets = new Uint32Array(tokens.length + 1);
  const gaps = [];
  const unreadable = Symbol('unreadable page');
  for (let i = 0; i < tokens.length; i++) {
    offsets[i + 1] = offsets[i] + tokens[i].length;
    if (source.gapOffsets[gaps.length] === offsets[i]) {
      gaps.push(i);
      tokens[i] = unreadable;
    }
  }
  return { ...source, tokens, offsets, gaps };
}

function uniqueWindows(codes, start, end, stride) {
  const windows = new Map();
  let hash = 0;
  let gap = start - 1;
  for (let i = start; i < end; i++) {
    hash = (Math.imul(hash, hashBase) + codes[i]) >>> 0;
    if (!codes[i]) gap = i;
    const first = i + 1 - anchorWidth;
    if (first < start) continue;
    if (first > start) hash = (hash - Math.imul(codes[first - 1], anchorPower)) >>> 0;
    if (first <= gap || hash % stride) continue;
    windows.set(hash, windows.has(hash) ? -1 : first);
  }
  return windows;
}

function increasingAnchors(candidates) {
  const tails = [];
  const previous = new Int32Array(candidates.length).fill(-1);
  for (const [i, candidate] of candidates.entries()) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (candidates[tails[middle]].revised < candidate.revised) low = middle + 1;
      else high = middle;
    }
    if (low) previous[i] = tails[low - 1];
    tails[low] = i;
  }
  const ordered = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) ordered.push(candidates[i]);
  return ordered.reverse();
}

function textAnchors(earlier, revised, start, earlierEnd, revisedEnd) {
  const words = new Map();
  const codes = (tokens, end) => Uint32Array.from(tokens.slice(start, end), (token) => {
    if (typeof token !== 'string') return 0;
    if (!words.has(token)) words.set(token, words.size + 1);
    return words.get(token);
  });
  const left = codes(earlier, earlierEnd);
  const right = codes(revised, revisedEnd);
  const stride = Math.max(1, Math.ceil(Math.max(left.length, right.length) / 160_000));
  const later = uniqueWindows(right, 0, right.length, stride);
  const candidates = [];
  for (const [key, a] of uniqueWindows(left, 0, left.length, stride)) {
    const b = later.get(key);
    if (a < 0 || b === undefined || b < 0) continue;
    const first = a + start;
    const second = b + start;
    // Use exact tokens before accepting a hash match.
    if (earlier.slice(first, first + anchorWidth).every((token, i) => token === revised[second + i])) {
      candidates.push({ earlier: first, revised: second });
    }
  }
  const spans = [];
  for (const anchor of increasingAnchors(candidates)) {
    const previous = spans.at(-1);
    if (previous && previous.earlier + previous.length >= anchor.earlier &&
        anchor.earlier - previous.earlier === anchor.revised - previous.revised) {
      previous.length = anchor.earlier - previous.earlier + anchorWidth;
    } else if (!previous || (previous.earlier + previous.length <= anchor.earlier && previous.revised + previous.length <= anchor.revised)) {
      spans.push({ ...anchor, length: anchorWidth });
    }
  }
  return spans;
}

const hasGap = (source, start, end) => source.gaps.some((gap) => gap >= start && gap < end);

function pagesAt(source, start, end) {
  let first = source.offsets[start];
  let last = source.offsets[end];
  if (source.text[first] === ' ' && first < last) first++;
  if (source.text[last - 1] === ' ' && first < last) last--;
  const touched = source.spans.filter((span) => span.start < last && span.end > first);
  if (touched.length) return touched.map(({ page }) => page);
  const adjacent = source.spans.find((span) => span.end > first) ?? source.spans.at(-1);
  return adjacent ? [adjacent.page] : [];
}

function sourceContext(source, start, end) {
  let first = Math.max(0, start - 20);
  let last = Math.min(source.tokens.length, end + 20);
  const blockedBefore = source.gaps.findLast((gap) => gap >= first && gap < start);
  const blockedAfter = source.gaps.find((gap) => gap >= end && gap < last);
  if (blockedBefore !== undefined) first = blockedBefore + 1;
  if (blockedAfter !== undefined) last = blockedAfter;
  return revisionContext(source.text.slice(source.offsets[first], source.offsets[start]),
    source.text.slice(source.offsets[end], source.offsets[last]));
}

export function compareContinuousWording(earlierPages, revisedPages) {
  const left = buildSource(earlierPages);
  const right = buildSource(revisedPages);
  const coverage = { earlier: left.unreadable, revised: right.unreadable };
  if (left.limited || right.limited) return { rows: [], total: 0, limited: true, coverage };
  if (left.text === right.text) return { rows: [], total: 0, coverage };

  const earlier = indexSource(left);
  const revised = indexSource(right);
  const a = earlier.tokens;
  const b = revised.tokens;
  const groups = new Map();
  let total = 0;
  let retained = 0;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  function record(diff, aStart, bStart) {
    total += diff.total;
    for (const { before, after, earlierRange, revisedRange } of diff.changes) {
      const [aFirst, aLast] = earlierRange.map((index) => aStart + index);
      const [bFirst, bLast] = revisedRange.map((index) => bStart + index);
      const beforePages = pagesAt(earlier, aFirst, aLast);
      const afterPages = pagesAt(revised, bFirst, bLast);
      const sources = { earlier: beforePages.map(({ number }) => number), revised: afterPages.map(({ number }) => number) };
      const key = sources.earlier.join(',') + '/' + sources.revised.join(',');
      if (!groups.has(key)) {
        const notes = (pages) => pages.filter(({ ocr }) => ocr).map(({ number, ocr }) => ({ page: number, ocr }));
        groups.set(key, { earlier: sources.earlier[0], revised: sources.revised[0], sources,
          recognition: { earlier: notes(beforePages), revised: notes(afterPages) }, text: { changes: [], total: 0 } });
      }
      const row = groups.get(key);
      const { lead, tail } = sourceContext(earlier, aFirst, aLast);
      const { lead: revisedLead, tail: revisedTail } = sourceContext(revised, bFirst, bLast);
      row.text.changes.push({ lead, before, after, tail, revisedLead, revisedTail });
      row.text.total++;
      if (diff.coarse) row.text.coarse = true;
      retained++;
    }
  }

  const canCompare = (aStart, aEnd, bStart, bEnd) => !hasGap(earlier, aStart, aEnd) && !hasGap(revised, bStart, bEnd);
  const diff = (aStart, aEnd, bStart, bEnd) => revisionTokenChanges(a.slice(aStart, aEnd), b.slice(bStart, bEnd),
    { includeRanges: true, limit: findingLimit - retained });
  const direct = endA + endB - 2 * start < 16_000 && canCompare(start, endA, start, endB) ? diff(start, endA, start, endB) : null;
  if (direct && !direct.coarse) record(direct, start, start);
  else {
    let aStart = start;
    let bStart = start;
    const anchors = textAnchors(a, b, start, endA, endB);
    for (const anchor of [...anchors, { earlier: endA, revised: endB, length: 0 }]) {
      if ((aStart < anchor.earlier || bStart < anchor.revised) && canCompare(aStart, anchor.earlier, bStart, anchor.revised)) {
        record(diff(aStart, anchor.earlier, bStart, anchor.revised), aStart, bStart);
      }
      aStart = anchor.earlier + anchor.length;
      bStart = anchor.revised + anchor.length;
    }
  }
  return { rows: [...groups.values()], total, hidden: total - retained, coverage };
}
