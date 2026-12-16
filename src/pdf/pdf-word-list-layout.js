import { lineJoin, readingLineContent } from './layout.js';
import { makeWordList, sameWordListStyle, wordListMarkerOptions } from './pdf-word-lists.js';

const sameSize = (a, b) => Math.abs(a - b) <= Math.max(1, Math.min(a, b) * .15);
const indentTolerance = (size) => Math.max(2, size * .28);
const verticalStep = (above, below, scale) => above && above.lane === below.lane &&
  above.y - below.y > below.size * .45 && above.y - below.y <= scale * below.size;
const afterMarker = (earlier, next) => sameWordListStyle(earlier, next) &&
  (earlier.number == null ? next.number == null : next.number === earlier.number + 1);

function removeAttachedMarker(run, offset) {
  const original = run.parts ?? [{ text: run.text, link: run.link }];
  if (original.map(({ text }) => text).join('') !== run.text) return null;
  const parts = [];
  let leading = offset;
  for (const part of original) {
    if (leading && part.link) return null;
    const text = part.text.slice(leading);
    if (text) parts.push({ ...part, text });
    leading = Math.max(0, leading - part.text.length);
  }
  return { ...run, text: run.text.slice(offset), parts, spaceBefore: false };
}

function visualItem(line, bodySize, readMarker, inlineMarkers, bodyInset) {
  if (!line.runs?.length || line.vertical || line.rtl || line.size > bodySize * 1.2) return null;
  const [marker, ...following] = line.runs;
  const label = readMarker(marker, marker.text);
  const options = label ? wordListMarkerOptions(label) : [];
  if (options.length && following.length) {
    const body = following[0];
    const offset = body.x - marker.x;
    const gap = body.x - marker.right;
    const inline = inlineMarkers && gap <= body.size * .6;
    if (marker.link || marker.parts?.some(({ link }) => link) || !sameSize(marker.size, body.size) ||
        offset < body.size * .72 || offset > body.size * 4.4 || gap < body.size * (inline ? .13 : .22) ||
        following.some((run, index) => index && run.x - following[index - 1].right > body.size * 1.9)) return null;
    return { label, options, x: marker.x, right: marker.right, textX: inline ? undefined : body.x,
      textInset: inline ? 0 : bodyInset(body),
      size: body.size, detached: !inline, ...readingLineContent(following) };
  }
  const prefix = /^(\S{1,18})\s+(?=\S)/u.exec(marker.text);
  if (!prefix || line.widestGap > line.size * 1.9) return null;
  const attachedLabel = readMarker(marker, prefix[1]);
  const styles = attachedLabel ? wordListMarkerOptions(attachedLabel) : [];
  if (!styles.length) return null;
  const wording = removeAttachedMarker(marker, prefix[0].length);
  if (!wording) return null;
  return { label: attachedLabel, options: styles, x: marker.x, size: marker.size, detached: false,
    ...readingLineContent([wording, ...following]) };
}

export function matchesBodyIndent(first, item, tolerance) {
  const shift = (item.textX ?? item.x) - (first.textX ?? first.x);
  return shift >= -tolerance - (first.textInset ?? 0) && shift <= tolerance + (item.textInset ?? 0);
}

function sameIndent(first, item) {
  const tolerance = indentTolerance(first.size);
  const left = Math.abs(first.x - item.x) <= tolerance;
  if (first.textX == null || item.textX == null) return left;
  const right = first.right != null && item.right != null && Math.abs(first.right - item.right) <= tolerance;
  return (left || right) && matchesBodyIndent(first, item, tolerance);
}

function isContinuation(line, above, item, candidate, textX) {
  if (!line?.runs || candidate || line.vertical || line.rtl || !sameSize(line.size, item.size) ||
      line.widestGap > item.size * 1.9 || !verticalStep(above, line, 1.6)) return false;
  return textX == null ? line.x - item.x >= item.size * .85 && line.x - item.x <= item.size * 3.9 :
    matchesBodyIndent({ textX, textInset: item.textInset }, line, indentTolerance(item.size));
}

export function recoverLayoutWordLists(lines, bodySize, page, {
  readMarker = (_run, label) => label, inlineMarkers = false, bodyInset = () => 0,
  inferLists = true, literalParagraphs = false,
} = {}) {
  const candidates = lines.map((line) => visualItem(line, bodySize, readMarker, inlineMarkers, bodyInset));

  function literalLines() {
    let lastMarker;
    return lines.map((line, index) => {
      const marker = candidates[index];
      if (marker?.detached) {
        lastMarker = marker;
        return { ...line, startParagraph: true, paragraphIndent: marker.textX };
      }
      const previous = lines[index - 1];
      if (!lastMarker || isContinuation(line, previous, lastMarker, marker, lastMarker.textX)) return line;
      const followsGap = line.lane === previous.lane && previous.y - line.y > 2 * Math.max(line.size, lastMarker.size);
      lastMarker = undefined;
      return followsGap ? { ...line, startParagraph: true } : line;
    });
  }

  if (!inferLists) return literalParagraphs ? literalLines() : lines;

  function readList(start, depth) {
    const first = candidates[start];
    if (!first || depth > 8) return null;
    const items = [];
    let cursor = start;
    let geometry = first;
    let styles = [];
    let detached = 0;
    let wrapped = false;
    let firstNested;
    while (cursor < lines.length) {
      const item = candidates[cursor];
      if (!item || !sameSize(item.size, geometry.size) || !sameIndent(geometry, item) ||
          (items.length && !verticalStep(lines[cursor - 1], lines[cursor], 2.55))) break;
      const profile = items.length ? item.options.filter((option) => styles.some((known) => afterMarker(known, option))) : item.options;
      if (!profile.length) break;
      styles = profile;
      if (item.detached) detached++;
      const paragraph = { kind: 'paragraph', text: item.text, parts: [...item.parts] };
      const body = [paragraph];
      let textX = item.textX ?? geometry.textX;
      cursor++;
      while (isContinuation(lines[cursor], lines[cursor - 1], item, candidates[cursor], textX)) {
        const line = lines[cursor++];
        const space = lineJoin(paragraph.text, line.text);
        paragraph.text += space + line.text;
        if (space) paragraph.parts.push({ text: space });
        paragraph.parts.push(...line.parts);
        textX ??= line.x;
        wrapped = true;
      }
      if (textX != null && (geometry.textX == null || geometry.textInset && !item.textInset && item.textX != null)) {
        geometry = { ...geometry, textX, textInset: item.textInset, right: item.right };
      }
      while (candidates[cursor]?.x - item.x >= item.size * .85 &&
          (textX == null || candidates[cursor].x >= textX - indentTolerance(item.size) - (item.textInset ?? 0)) &&
          verticalStep(lines[cursor - 1], lines[cursor], 2.55)) {
        const nested = readList(cursor, depth + 1);
        if (!nested?.block) break;
        firstNested ??= cursor;
        body.push(nested.block);
        cursor = nested.end;
      }
      items.push({ label: item.label, body });
    }
    if (items.length < 2 || (detached < 2 && !wrapped)) return { end: firstNested ?? cursor };
    const block = makeWordList(`layout-${page}-${start}`, items, 'Layout');
    const { x, textX, textInset, size } = geometry;
    return { block, end: cursor, geometry: { x, textX, textInset, size } };
  }

  const transformed = [];
  for (let cursor = 0; cursor < lines.length;) {
    const group = readList(cursor, 0);
    if (!group?.block) {
      const end = Math.max(cursor + 1, group?.end ?? 0);
      while (cursor < end) transformed.push(lines[cursor++]);
      continue;
    }
    const { block, end, geometry } = group;
    transformed.push({ block: { ...block, visualList: { ...geometry, sourceId: block.id } } });
    cursor = end;
  }
  return literalParagraphs && !transformed.some(({ block }) => block?.kind === 'list') ? literalLines() : transformed;
}

function samePageSeries(previous, first) {
  if (!previous?.visualList || !first?.visualList || previous.format === 'bullet' || !sameWordListStyle(previous, first)) return false;
  const last = previous.items.at(-1).number;
  const before = previous.visualList, after = first.visualList;
  return first.items[0].number === last + 1 && sameSize(before.size, after.size) &&
    matchesBodyIndent(before, after, indentTolerance(before.size));
}

export function joinLayoutWordListPages(pages) {
  let previous;
  return pages.map((page) => {
    let blocks = page.blocks;
    for (const [index, block] of blocks.entries()) {
      if (!block.visualList) continue;
      const id = index === 0 && previous?.number === page.number - 1 && samePageSeries(previous.blocks.at(-1), block) ?
        previous.blocks.at(-1).id : block.visualList.sourceId;
      if (block.id === id) continue;
      if (blocks === page.blocks) blocks = blocks.slice();
      blocks[index] = { ...block, id };
    }
    previous = blocks === page.blocks ? page : { ...page, blocks };
    return previous;
  });
}
