import { buildSnippet, charRangeForTextOffsets, matchPageText } from '@embedpdf/engine-core';
import { removeSearchSpacing, usesCompactSpacing } from '../ocr.js';
import { cleanScriptSpacing, foldSearchLetters, overprintedClusters, usesScriptSpacing } from '../script-spacing.js';
import { crossesFindColumn } from './find-navigation.js';
import { cancellable, samePage } from './session.js';
import { finishPrebaseCluster, joinClusterSegments, usesRtlText, visualMatches } from './visual-text.js';

// Only gaps within the same script can be synthesized. Keep mixed
// queries such as "AB 中文" distinct from "AB中文".
function sameSpelling(value, query) {
  const normalize = (s) => removeSearchSpacing(
    foldSearchLetters(s, query.matchCase, !query.matchDiacritics).replace(/\s+/gu, ' '));
  const text = normalize(value);
  return matchPageText(text, { ...query, text: normalize(query.text), wholeWord: false }).some((hit) =>
    !hit.start && (hit.count === text.length || !query.matchDiacritics && /^\p{M}+$/u.test(text.slice(hit.count))));
}

function projectedMatches(snapshot, layout, query, spacing, compact) {
  const offsets = [];
  const text = spacing ? cleanScriptSpacing(snapshot, layout, undefined, offsets) : snapshot.text;
  const detached = spacing ? overprintedClusters(snapshot, layout).filter((hit) => hit.detached) : [];
  const fold = (value) => foldSearchLetters(value, query.matchCase, !query.matchDiacritics);
  const matches = [];
  const term = { ...query, text: fold(query.text), ignoreWhitespace: compact || query.ignoreWhitespace };
  for (const range of matchPageText(fold(text), term)) {
    // Accent-insensitive matching can end before the last tone or vowel
    // sign. Erase the complete cluster, including any overprints inside it.
    let end = range.start + range.count;
    while (end < text.length && /\p{M}/u.test(text[end])) end++;
    if (compact && !query.ignoreWhitespace && !sameSpelling(text.slice(range.start, end), query)) continue;
    const start = offsets[range.start] ?? range.start;
    const count = (offsets[end - 1] ?? end - 1) + 1 - start;
    const chars = charRangeForTextOffsets(snapshot, { start, count });
    const raw = layout.segments(chars);
    let join = /[ำຳ]/u.test(text.slice(range.start, end));
    for (const { first, second } of detached) {
      if (second.start < first.start && chars.start === first.start && chars.count >= first.count) {
        raw.unshift(...layout.segments(second));
        join = true;
      } else if (chars.start <= first.start && first.start + first.count === chars.start + chars.count) {
        raw.push(...layout.segments(second));
        join = true;
      }
    }
    let segments = join ? joinClusterSegments(raw) : raw;
    if (/[\u0bc6-\u0bcc]/u.test(text[end - 1])) segments = finishPrebaseCluster(layout, chars, segments);
    if (compact && crossesFindColumn(segments)) continue;
    matches.push({ ...chars, segments, ...(query.snippets && {
      snippet: buildSnippet(text, { start: range.start, count: end - range.start }),
    }) });
  }
  return matches;
}

// Keep engine authorization, cursor invalidation and page budgets intact.
// Only project pages which can contain the relevant script. Never request
// page text for search-only grants, including on a continuation.
export async function searchPdfText(doc, query, signal) {
  const compact = usesCompactSpacing(query.text);
  const spacing = usesScriptSpacing(query.text);
  const rtl = usesRtlText(query.text);
  const dotted = !query.matchCase && query.matchDiacritics && /[iIİı]/u.test(query.text);
  const strokes = !query.matchDiacritics && /[dDlLoOhHĐđŁłØøĦħ]/u.test(query.text);
  if (query.regex || !(compact || spacing || rtl || strokes || dotted) || !doc.security.allows('doc.text.copy')) {
    return cancellable(doc.search.query(query), signal);
  }
  // For ordinary CJK/Korean and dotted I, let the worker handle the
  // folded index and read only matching snippets, not the page layouts.
  if (!spacing && !rtl && !strokes) {
    const batch = await cancellable(doc.search.query({ ...query, snippets: true,
      ignoreWhitespace: compact || query.ignoreWhitespace, matchDiacritics: dotted ? false : query.matchDiacritics,
    }), signal);
    const matches = [];
    for (const candidate of batch.matches) {
      const { snippet, ...geometry } = candidate;
      if (compact && crossesFindColumn(candidate.segments) || !sameSpelling(snippet.match, query)) continue;
      matches.push(query.snippets ? candidate : geometry);
    }
    return { ...batch, matches };
  }
  const { cursor, ...filters } = query;
  const batch = await cancellable(doc.search.query({ ...filters, cursor: cursor?.native }), signal);
  const { pages } = await cancellable(doc.pages.list(), signal);
  const start = query.from ? pages.findIndex(({ ref }) => samePage(ref, query.from)) : 0;
  const matches = [];
  let at = 0;
  for (let index = cursor?.scanned ?? query.skip ?? 0; index < batch.pagesSearched; index++) {
    const page = pages[(start + index) % pages.length].ref;
    const first = at;
    while (at < batch.matches.length && samePage(batch.matches[at].page, page)) at++;
    const native = batch.matches.slice(first, at);
    const access = doc.page(page).text;
    const snapshot = await cancellable(access.get(), signal);
    const text = snapshot.text;
    const positioned = rtl && usesRtlText(text);
    if (!positioned && !(compact && usesCompactSpacing(text) || spacing && usesScriptSpacing(text) ||
        strokes && /[ĐđŁłØøĦħ]/u.test(text + query.text) || dotted && /[İı]/u.test(text + query.text))) {
      for (const hit of native) matches.push(hit);
      continue;
    }
    const layout = await cancellable(access.layout(), signal);
    const projected = projectedMatches(snapshot, layout, query, spacing, compact);
    if (positioned) {
      // Prefer logical row geometry, but preserve searchable OCR and
      // vertical runs where the native order already described a match.
      const visual = visualMatches(snapshot, layout, query);
      const occupied = new Set();
      for (const hit of visual) for (const { start, count } of hit.ranges ?? [hit]) {
        for (let i = start; i < start + count; i++) occupied.add(i);
      }
      for (const hit of projected) if (!occupied.has(hit.start)) visual.push(hit);
      visual.sort((a, b) => a.start - b.start);
      for (const hit of visual) matches.push({ page, ...hit });
    } else for (const hit of projected) matches.push({ page, ...hit });
  }
  return { ...batch, matches, nextCursor: batch.nextCursor && { native: batch.nextCursor, scanned: batch.pagesSearched } };
}
