import { graphemeExcerpt } from '../shared/text-segments.js';
import { foldText, toOriginalRange, wordAt, wordBefore } from '@embedpdf/engine-core';
import { recognizedCjkSpacing, removeSearchSpacing, usesCompactSpacing } from './ocr.js';
import { composeAffine } from './affine.js';
import { foldSearchLetters } from './script-spacing.js';
import { sourceLowercaseOffset, wordApostrophes } from '../shared/case-offset.js';

export const pageTextLimit = 350_000;
export const pageRunLimit = 18_000;

export function readingProjection(view, item) {
  const transform = composeAffine(view.transform, item.transform);
  transform[5] = view.height - transform[5];
  return { transform, width: item.width * view.userUnit };
}

// Upright vertical Japanese can be encoded as individually positioned
// horizontal glyphs. Require a persistent top-to-bottom advance, so a
// horizontal heading or the first column of a table stays horizontal.
function uprightColumns(runs) {
  if (runs.length < 6) return false;
  let advances = 0;
  for (const [index, run] of runs.entries()) {
    if (!/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}％ー]$/u.test(run.text)) return false;
    const last = runs[index - 1];
    if (last && Math.abs(last.x - run.x) < run.size * .2 && last.y - run.y > run.size * .65 &&
        last.y - run.y < run.size * 1.35) advances++;
  }
  return advances >= runs.length * .7;
}

// Connected Arabic letters can climb within one word in Nastaliq. Group
// those glyphs at their common baseline without moving the source boxes.
function scriptBaselines(runs) {
  const baselines = new Map();
  for (let i = 0; i < runs.length; i++) {
    const first = runs[i];
    if (!first.rtl || !/\p{Script=Arabic}/u.test(first.text)) continue;
    let lowest = first.y;
    let j = i + 1;
    while (j < runs.length) {
      const next = runs[j];
      const last = runs[j - 1];
      if (!next.rtl || Math.abs(next.y - first.y) > first.size * .75 ||
          Math.max(next.x - last.right, last.x - next.right) > first.size * .35) break;
      lowest = Math.min(lowest, next.y);
      j++;
    }
    for (let cursor = i; cursor < j; cursor++) baselines.set(runs[cursor], lowest);
    i = j - 1;
  }
  return baselines;
}

export function readingLayout(items, width, project = (item) => item, {
  insertions = [], retainRuns = false, retainGeometry = false, detectColumns = true, transformLines, searchBreaks,
} = {}) {
  const bodyFonts = new Map();
  const runs = [];
  let chars = 0;
  let truncated = false;
  for (const item of items) {
    const text = item.str?.trim();
    if (!text) continue;
    chars += item.str.length;
    if (chars > pageTextLimit || runs.length >= pageRunLimit) {
      truncated = true;
      break;
    }
    const { transform, width: advance, link, parts } = project(item);
    const [, b, c, d, x, y] = transform;
    const size = Math.max(1, Math.hypot(c, d));
    const bucket = Math.round(size);
    bodyFonts.set(bucket, (bodyFonts.get(bucket) ?? 0) + Math.min(text.length, 100));
    runs.push({ text, x, y, size, right: x + Math.max(0, advance), spaceBefore: /^\s/.test(item.str), spaceAfter: /\s$/.test(item.str),
      rtl: item.dir === 'rtl' || item.dir == null && /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text),
      vertical: item.dir === 'ttb' || Math.abs(b) > size * .6, link, parts, ...(transformLines && { item }) });
  }
  if (!runs.length) return { blocks: insertions.map(({ block }) => block), text: '', truncated };
  const upright = uprightColumns(runs);
  if (upright || runs.filter((run) => run.vertical).length > runs.length / 2) {
    const text = runs.map((run) => run.text).join(upright ? '' : ' ');
    let columnBreaks;
    if (searchBreaks) {
      let offset = 0;
      for (const [index, run] of runs.entries()) {
        const last = runs[index - 1];
        if (last && run.vertical && last.vertical) {
          const size = Math.max(run.size, last.size);
          const gap = Math.abs(run.y - last.y) - Math.max(run.right - run.x, last.right - last.x);
          if (Math.abs(run.x - last.x) < size * .4 && gap > size * 3) {
            searchBreaks.push(offset);
            (columnBreaks ??= []).push(offset);
          }
        }
        offset += run.text.length + (upright ? 0 : 1);
      }
    }
    const parts = retainRuns ? runs.flatMap((run, index) => {
      const source = run.parts ?? [{ text: run.text, link: run.link }];
      return index && !upright ? [{ text: ' ' }, ...source] : source;
    }) : undefined;
    const fields = columnBreaks && { columnBreaks };
    return { blocks: [{ kind: 'paragraph', text, ...(retainRuns && { parts }), ...fields },
      ...insertions.map(({ block }) => block)], text, truncated, ...fields };
  }
  const body = [...bodyFonts].sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  const baselines = scriptBaselines(runs);
  const baselineOf = (run) => baselines.get(run) ?? run.y;
  for (const run of runs.sort((a, b) => baselineOf(b) - baselineOf(a) || a.x - b.x)) {
    const previous = rows.at(-1);
    if (previous && Math.abs(previous.y - baselineOf(run)) < Math.max(2, Math.min(run.size, body) * .22)) previous.runs.push(run);
    else rows.push({ y: baselineOf(run), runs: [run] });
  }
  for (let i = 0; i + 1 < rows.length; i++) {
    const upper = rows[i];
    const baseline = rows[i + 1];
    const size = baseline.runs.reduce((largest, run) => Math.max(largest, run.size), 1);
    const isSuperscript = upper.y - baseline.y < size * .62 &&
      upper.runs.every((run) => run.size < size * .78 && /^[\s*+†‡§#$⁎∗,]+$/u.test(run.text) &&
        baseline.runs.some((below) => Math.abs(below.right - run.x) < size * 1.5 || Math.abs(below.x - run.right) < size * 1.5));
    if (isSuperscript) {
      baseline.runs.push(...upper.runs);
      rows.splice(i--, 1);
    }
  }
  // Detect a consistent central gutter. Headings that span it delimit zones
  // so a full-width line stays ahead of the two columns below it.
  const candidates = detectColumns ? [.45, .48, .5, .52, .55].map((fraction) => {
    const divider = width * fraction;
    const score = rows.filter(({ runs: row }) => {
      const left = row.filter((run) => run.x < divider);
      const right = row.filter((run) => run.x >= divider);
      return left.length && right.length && Math.max(...left.map((run) => run.right)) < divider &&
        Math.min(...right.map((run) => run.x)) - Math.max(...left.map((run) => run.right)) > body * 1.8;
    }).length;
    return { divider, score };
  }).sort((a, b) => b.score - a.score) : [];
  const columns = candidates.length && candidates[0].score >= Math.max(5, rows.length * .16);
  const lines = [];
  const left = [];
  const right = [];
  const assemble = (parts, y, lane) => assembleLine(parts, y, lane, retainRuns || Boolean(transformLines),
    retainGeometry || Boolean(transformLines), Boolean(searchBreaks));
  function flush() {
    lines.push(...left, ...right);
    left.length = 0;
    right.length = 0;
  }
  const layoutRows = insertions.length ? [...rows, ...insertions].sort((a, b) => b.y - a.y) : rows;
  for (const row of layoutRows) {
    if (row.block) {
      if (!columns || row.x < candidates[0].divider && row.right >= candidates[0].divider) {
        flush();
        lines.push(row);
      } else (row.x < candidates[0].divider ? left : right).push(row);
      continue;
    }
    if (!columns) { lines.push(assemble(row.runs, row.y, 0)); continue; }
    const { divider } = candidates[0];
    const a = row.runs.filter((run) => run.x < divider);
    const b = row.runs.filter((run) => run.x >= divider);
    if (a.some((run) => run.right > divider + body * .7) || row.runs.some((run) => run.size > body * 1.6)) {
      flush();
      lines.push(assemble(row.runs, row.y, 0));
    } else {
      if (a.length) left.push(assemble(a, row.y, 1));
      if (b.length) right.push(assemble(b, row.y, 2));
    }
  }
  flush();
  // A wrapped RTL sentence can end in an entirely Latin identifier.
  // PDF.js then sees the full stop first, either alone or in the LTR run.
  // Preserve link spans and avoid moving punctuation on ordinary LTR lines.
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i], previous = lines[i - 1];
    if (!previous.rtl || line.rtl || !line.text || line.lane !== previous.lane ||
        previous.y - line.y > body * 2 || previous.y <= line.y ||
        !/^[.!?]\p{Script=Latin}/u.test(line.text) || /[.!?]$/u.test(line.text)) continue;
    line.text = line.text.slice(1) + line.text[0];
    if (line.parts?.length) {
      const [first] = line.parts;
      line.parts = [...(first.text.length > 1 ? [{ ...first, text: first.text.slice(1) }] : []),
        ...line.parts.slice(1), { ...first, text: first.text[0] }];
    }
  }
  if (retainGeometry) return { lines, bodySize: body, truncated };
  const blocks = [];
  let previous;
  let previousX;
  let blockStart = 0;
  let columnBreaks;
  function recordSearchBreaks(block, line, offset) {
    if (offset > 0) searchBreaks.push(offset);
    if (previous?.lane && line.lane && previous.lane !== line.lane) (columnBreaks ??= []).push(offset);
    for (const gap of line.gaps ?? []) {
      const at = offset + gap.index;
      searchBreaks.push(at);
      if (gap.wide) {
        (columnBreaks ??= []).push(at);
        (block.columnBreaks ??= []).push(at - blockStart);
      }
    }
  }
  function append(block, line, separator) {
    if (searchBreaks) recordSearchBreaks(block, line, blockStart + block.text.length + separator.length);
    block.text += separator + line.text;
    if (line.parts) {
      if (separator) block.parts.push({ text: separator });
      block.parts.push(...line.parts);
    }
  }
  for (const line of transformLines ? transformLines(lines, body) : lines) {
    if (line.block) {
      blocks.push(line.block);
      previous = null;
      continue;
    }
    const heading = line.paragraphIndent == null && line.text.length < 190 && (line.size > body * 1.25 ||
      /^\d{1,2}(?:\.\d{1,2})*\.?\s+[A-Z][A-Za-z][^.!?]+$/.test(line.text) && line.text.length < 72);
    const firstX = line.paragraphIndent ?? line.runs?.[0]?.x ?? line.x;
    const startsBlock = line.startParagraph || !previous || previous.lane !== line.lane || previous.y - line.y > body * 1.8 ||
      previous.y <= line.y || Math.abs(previousX - firstX) > body * 1.65;
    const headingContinuation = !line.startParagraph && previous && heading && blocks.at(-1)?.kind === 'heading' && previous.lane === line.lane &&
      previous.y - line.y <= line.size * 1.6 && Math.abs(previous.size - line.size) <= line.size * .15;
    if (headingContinuation) append(blocks.at(-1), line, ' ');
    else if (heading || startsBlock || blocks.at(-1)?.kind === 'heading') {
      const block = { kind: heading ? 'heading' : 'paragraph', text: line.text,
        ...(line.startParagraph && { startParagraph: true }), ...(retainRuns && { parts: line.parts, fontSize: line.size, rtl: line.rtl }) };
      if (searchBreaks) {
        if (blocks.length) blockStart += blocks.at(-1).text.length + 2;
        recordSearchBreaks(block, line, blockStart);
      }
      blocks.push(block);
    } else append(blocks.at(-1), line, lineJoin(blocks.at(-1).text, line.text));
    previous = line;
    previousX = firstX;
  }
  return { blocks, text: blocks.map((block) => block.text).filter(Boolean).join('\n\n'), truncated, ...(columnBreaks && { columnBreaks }) };
}

export function lineJoin(a, b) {
  if (/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]$/u.test(a) &&
      /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]/u.test(b)) return '';
  return ' ';
}

function assembleLine(runs, y, lane, retainRuns, retainGeometry, trackGaps) {
  const rtl = runs.filter((run) => run.rtl).length > runs.length / 2;
  runs.sort((a, b) => rtl ? b.x - a.x || b.right - a.right : a.x - b.x);
  // A marked-content boundary can split one number. Digits still
  // advance to the right inside an otherwise right-to-left line.
  if (rtl) {
    const numeric = /^\p{Nd}[\p{Nd}.,٫٬]*$/u;
    for (let i = 0; i < runs.length; i++) {
      // A neutral-only run has no intrinsic bidi direction. In RTL
      // context the closing bracket belongs next to the preceding number.
      const run = runs[i];
      if (/^[—–-]\s+[)\]}]$/u.test(run.text) && i && numeric.test(runs[i - 1].text)) {
        runs[i] = { ...run, text: [...run.text].reverse().join(''),
          parts: run.parts?.slice().reverse().map((part) => ({ ...part, text: [...part.text].reverse().join('') })) };
      }
      if (!numeric.test(runs[i].text)) continue;
      let end = i + 1;
      while (end < runs.length && numeric.test(runs[end].text) &&
          runs[end - 1].x - runs[end].right < runs[end].size * .09) end++;
      if (end > i + 1) {
        const group = runs.slice(i, end).reverse();
        runs.splice(i, group.length, { ...group[0], right: group.at(-1).right,
          text: group.map(({ text }) => text).join(''),
          parts: group.flatMap((run) => run.parts ?? [{ text: run.text, link: run.link }]) });
      }
    }
  }
  let text = '';
  const parts = retainRuns ? [] : null;
  let last;
  let size = 1;
  let widestGap = 0;
  let gaps;
  for (const run of runs) {
    const gap = last ? rtl ? last.x - run.right : run.x - last.right : 0;
    // Keep a physical gutter distinct from tracking or a shortened word.
    if (trackGaps && last && gap > Math.max(last.size, run.size) * 1.8) {
      (gaps ??= []).push({ index: text.length, wide: gap > Math.max(last.size, run.size) * 3 });
    }
    // Sloping glyphs in the middle of an Arabic word may leave a
    // little more than a tenth of an em between their advance boxes.
    const tracking = rtl && last?.rtl && run.rtl && Math.abs(last.y - run.y) > run.size * .1 ? .125 : .09;
    if (last && !/^[,.;:、，。)]/.test(run.text) && (run.spaceBefore || last.spaceAfter || gap > run.size * tracking)) {
      // A full-em gap separates fields even when both fragments use Han.
      const separator = gap >= Math.max(last.size, run.size) ? ' ' : lineJoin(text, run.text);
      text += separator;
      if (separator && parts) parts.push({ text: separator });
    }
    text += run.text;
    if (parts) parts.push(...(run.parts ?? [{ text: run.text, link: run.link }]));
    last = run;
    size = Math.max(size, run.size);
    widestGap = Math.max(widestGap, gap);
  }
  if (retainGeometry) return { text, y, size, lane, x: Math.min(...runs.map((run) => run.x)),
    right: Math.max(...runs.map((run) => run.right)), widestGap, rtl, vertical: runs.some((run) => run.vertical),
    ...(retainRuns && { runs, parts }) };
  return { text, y, size, x: runs[0].x, lane, parts, rtl, ...(gaps && { gaps }) };
}

export function readingLineText(runs) {
  return runs.length ? assembleLine([...runs], 0, 0, false, false).text : '';
}

export function readingLineContent(runs) {
  const { text, parts } = assembleLine([...runs], 0, 0, true, false);
  return { text, parts };
}

// A single wrap can split one word. Preserve paragraph boundaries.
const compactGap = String.raw`(?:[^\S\r\n]+|[^\S\r\n]*\r?\n[^\S\r\n]*)`;
// JavaScript whitespace includes the zero-width no-break space (FEFF)
// but excludes the actual zero-width word separator (200B).
const searchSpaces = String.raw`(?:[^\S\ufeff]|\u200b)+`;
const findWhitespace = new RegExp('(' + recognizedCjkSpacing(compactGap) + ')|' + searchSpaces, 'gu');
const termSpaces = new RegExp(searchSpaces, 'gu');

const markAt = (text, at) => at < text.length && /\p{M}/u.test(String.fromCodePoint(text.codePointAt(at)));

// Look across marks and formatting controls, but stop at an intentional
// zero-width space. Keep the original UTF-16 coordinates for highlights.
const extensionAt = (text, at) => at < text.length && text[at] !== '\u200b' &&
  /[\p{M}\p{Cf}]/u.test(String.fromCodePoint(text.codePointAt(at)));
function continuesWord(text, at) {
  while (at > 0) {
    const previous = at - (at >= 2 && text.codePointAt(at - 2) > 0xffff ? 2 : 1);
    if (!extensionAt(text, previous)) break;
    at = previous;
  }
  return wordBefore(text, at);
}

function wordFollows(text, at) {
  while (extensionAt(text, at)) at += text.codePointAt(at) > 0xffff ? 2 : 1;
  return wordAt(text, at);
}

// The final visible letter can have separately encoded combining marks.
// Include them in the source range even when searching without accents.
function foldedRange(mapped, at, length) {
  const { start, count } = toOriginalRange(mapped, at, length);
  let end = start + count;
  while (end < mapped.original.length) {
    const next = String.fromCodePoint(mapped.original.codePointAt(end));
    if (!/\p{M}/u.test(next)) break;
    end += next.length;
  }
  return { start, end };
}

// Expansion can yield several identical hits for one printed glyph (ß or ﬃ).
// Deduplicate before counting and skipping so Find Next uses the same indices.
function distinctHits(mapped, next, length) {
  if (!mapped) return next;
  let previous = -1;
  return (from) => {
    for (let at = next(from); at >= 0; at = next(at + length)) {
      if (previous >= 0 && mapped.map[previous] === mapped.map[at] &&
          mapped.map[previous + length - 1] === mapped.map[at + length - 1]) continue;
      previous = at;
      return at;
    }
    return -1;
  };
}

// Offsets always refer to the original text. In particular a whole-word
// boundary can be a space which is absent from the folded matching string.
function findSpacedText(text, term, { matchCase, wholeWord, ignoreAccents, searchBreaks = [], columnBreaks = [] }) {
  const flags = { keepCase: matchCase, keepMarks: !ignoreAccents, dropWhitespace: true };
  const mapped = foldText(foldSearchLetters(wordApostrophes(text), matchCase, ignoreAccents), flags);
  const needle = foldText(foldSearchLetters(wordApostrophes(term), matchCase, ignoreAccents), flags).folded;
  const compact = usesCompactSpacing(term);
  if (compact) searchBreaks = columnBreaks;
  let boundary = 0;
  function range(at) {
    return foldedRange(mapped, at, needle.length);
  }
  function next(from) {
    if (!needle) return -1;
    for (let at = mapped.folded.indexOf(needle, from); at >= 0; at = mapped.folded.indexOf(needle, at + 1)) {
      const { start, end } = range(at);
      while (boundary < searchBreaks.length && searchBreaks[boundary] <= start) boundary++;
      if (searchBreaks[boundary] < end || !compact && /[\r\n]/.test(text.slice(start, end))) continue;
      const after = at + needle.length;
      if (markAt(mapped.folded, after)) continue;
      // Several folded letters can belong to the same printed glyph (ﬁ, ß).
      if (wholeWord && (mapped.map[at - 1] === mapped.map[at] || mapped.map[after - 1] === mapped.map[after] ||
          continuesWord(text, start) || wordFollows(text, end))) continue;
      return at;
    }
    return -1;
  }
  return { clean: text, next: distinctHits(mapped, next, needle.length), length: needle.length, range };
}

function findText(text, term, options = {}, adjustments) {
  if (options.ignoreWhitespace) return findSpacedText(text, term, options);
  const { matchCase, wholeWord, columnBreaks, ignoreAccents } = options;
  // Map physical gutters to the same normalized coordinates as the hits.
  // Do not split on ordinary line breaks or insert markers into the text.
  const boundaries = [];
  let stop = 0, shift = 0;
  function recordColumns(offset) {
    while (stop < columnBreaks.length && columnBreaks[stop] <= offset) boundaries.push(columnBreaks[stop++] - shift);
  }
  const clean = text.replace(findWhitespace, (span, joined, offset) => {
    if (columnBreaks) recordColumns(offset);
    const length = joined ? 0 : 1;
    if (span.length !== length) {
      const boundary = offset - shift + length;
      shift += span.length - length;
      adjustments?.push({ boundary, shift, joined: Boolean(joined) });
    }
    return joined ? '' : ' ';
  });
  if (columnBreaks) recordColumns(text.length);
  const searchable = foldSearchLetters(wordApostrophes(clean), matchCase, ignoreAccents);
  const phrase = foldSearchLetters(wordApostrophes(removeSearchSpacing(term.replace(termSpaces, ' ').trim())), matchCase, ignoreAccents);
  // Keep the ordinary fast path. Separate marks and ligatures need the
  // same source map as accent-insensitive matches.
  const needsMap = /[Σςσßẞำຳ\ufb00-\ufb06\ufb50-\ufeff\uff01-\uff5e\p{M}\p{Cf}]/u;
  const expand = ignoreAccents || needsMap.test(clean) || needsMap.test(phrase);
  const flags = { keepCase: matchCase, keepMarks: !ignoreAccents };
  const mapped = expand && foldText(searchable, flags);
  const folded = expand ? mapped.folded : matchCase ? searchable : searchable.toLowerCase();
  const needle = expand ? foldText(phrase, flags).folded : matchCase ? phrase : phrase.toLowerCase();
  let column = 0;
  function next(from) {
    if (!needle) return -1;
    for (let match = folded.indexOf(needle, from); match >= 0; match = folded.indexOf(needle, match + 1)) {
      if (mapped && markAt(folded, match + needle.length)) continue;
      if (wholeWord && (continuesWord(folded, match) || wordFollows(folded, match + needle.length))) continue;
      if (column < boundaries.length) {
        const { start, end } = range(match);
        while (boundaries[column] <= start) column++;
        if (boundaries[column] < end) continue;
      }
      return match;
    }
    return -1;
  }
  function range(match) {
    if (mapped) return foldedRange(mapped, match, needle.length);
    return {
      start: sourceLowercaseOffset(clean, folded, match, true),
      end: sourceLowercaseOffset(clean, folded, match + needle.length, false),
    };
  }
  return { clean, next: distinctHits(mapped, next, needle.length), length: needle.length, range, boundaries };
}

export function locateText(text, term, options) {
  const { clean, next, length, range, boundaries } = findText(text, term, options);
  const first = next(0);
  if (first < 0) return null;
  let count = 1;
  for (let match = next(first + length); match >= 0; match = next(match + length)) count++;
  const hit = range(first);
  let start = Math.max(0, hit.start - 37);
  let end = Math.min(clean.length, hit.end + 68);
  const stops = options?.ignoreWhitespace ? options.searchBreaks : boundaries;
  if (stops?.length) {
    for (const stop of stops) {
      if (stop <= hit.start) start = Math.max(start, stop);
      else { end = Math.min(end, stop); break; }
    }
  }
  return { count, excerpt: graphemeExcerpt(clean, start, end, hit.start, hit.end) };
}

export function* textMatches(text, term, options, skip = 0) {
  const adjustments = [];
  const { next, length, range } = findText(text, term, options, adjustments);
  let index = 0, shift = 0;
  function sourceOffset(offset, start) {
    while (index < adjustments.length) {
      const entry = adjustments[index];
      if (entry.boundary > offset || entry.boundary === offset && entry.joined && !start) break;
      shift = entry.shift;
      index++;
    }
    return offset + shift;
  }
  for (let match = next(0); match >= 0; match = next(match + length)) {
    if (skip-- > 0) continue;
    const hit = range(match);
    yield { start: sourceOffset(hit.start, true), end: sourceOffset(hit.end, false) };
  }
}

export function textOccurrence(text, term, index, options) {
  return textMatches(text, term, options, index).next().value ?? null;
}
