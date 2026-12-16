import { graphemeSegments } from '../shared/text-segments.js';
import { readingProjection } from './layout.js';
import { appendWordLinkSpan } from './pdf-word-table-model.js';
import { viewportBox } from './viewport.js';

const bandOf = (y) => Math.floor(y / 4);
const horizontalOverlap = (left, right, box) => Math.min(right, box.left + box.width) - Math.max(left, box.left);

export async function sourceWordLinks(reader, number, view, selected, signal) {
  const links = new Map();
  for (const { href, dest, rect, areas = [rect] } of await reader.links(number)) {
    signal.throwIfAborted();
    const boxes = areas.map((area) => viewportBox(view, area)).filter((box) => box?.width && box.height);
    if (!boxes.length) continue;
    const destination = !href && dest ? await reader.destination(dest).catch(() => null) : undefined;
    if (!href && !selected.has(destination?.page)) continue;
    const key = href ?? destination.page;
    if (!links.has(key)) links.set(key, { target: href ? { href } : { page: destination.page }, boxes: [] });
    links.get(key).boxes.push(...boxes);
  }
  return [...links.values()];
}

function glyphBands(view, raw) {
  const lines = new Map();
  for (const { value, origin, bounds } of raw) {
    const [x, y] = view.convertToViewportPoint(...origin);
    const box = viewportBox(view, bounds);
    if (!box?.width || !box.height || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const band = bandOf(y);
    if (!lines.has(band)) lines.set(band, []);
    lines.get(band).push({ value, x, y, box });
  }
  return lines;
}

function ownerOf(box, candidates) {
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  let owner;
  for (const { target, boxes } of candidates) {
    if (!boxes.some((area) => x >= area.left && x <= area.left + area.width &&
      y >= area.top - .35 && y <= area.top + area.height + .35 &&
      horizontalOverlap(box.left, box.left + box.width, area) >= box.width * .55)) continue;
    if (owner) return null;
    owner = target;
  }
  return owner;
}

const normalizedCharacters = (text) => Array.from(text.normalize('NFKD')).filter((value) => !/\s/u.test(value));

function characterSpans(run, lines) {
  const { trimmed, left, right, baseline, direction, candidates } = run;
  const matching = [];
  for (let band = bandOf(baseline - .75); band <= bandOf(baseline + .75); band++) {
    for (const glyph of lines.get(band) ?? []) {
      if (Math.abs(glyph.y - baseline) <= .75 && glyph.x >= left - .25 && glyph.x < right - .02) matching.push(glyph);
    }
  }
  matching.sort((a, b) => direction * (a.x - b.x));
  const traced = matching.flatMap(({ value, box }) => {
    const link = ownerOf(box, candidates);
    return normalizedCharacters(value).map((character) => ({ character, link }));
  });
  // Reconcile the complete run. Nearby or duplicated text must not donate a link to a matching substring.
  let cursor = 0;
  const spans = [];
  for (const { segment, index } of graphemeSegments(trimmed)) {
    const wanted = normalizedCharacters(segment);
    if (!wanted.length) continue;
    const link = traced[cursor]?.link;
    for (const value of wanted) {
      const glyph = traced[cursor++];
      if (glyph?.character !== value || glyph.link === null || glyph.link !== link) return undefined;
    }
    if (link) appendWordLinkSpan(spans, trimmed, index, index + segment.length, link);
  }
  if (cursor === traced.length && spans.length) return spans;
  return undefined;
}

export async function resolveWordLinks(view, items, links, readGlyphs) {
  const result = new Map();
  if (!links.length) return result;
  const partial = [];
  for (const item of items) {
    const trimmed = item.str?.trim();
    if (!trimmed) continue;
    const { transform: [a, b, c, d, left, y], width } = readingProjection(view, item);
    if (!(width > 0)) continue;
    const size = Math.hypot(c, d);
    const baseline = view.height - y, right = left + width;
    const middle = baseline - size * .35;
    const candidates = links.flatMap(({ target, boxes }) => {
      const intersects = boxes.filter((box) => middle >= box.top - 1 && middle <= box.top + box.height + 1 &&
        horizontalOverlap(left, right, box) > Math.min(.25, width / 2));
      return intersects.length ? [{ target, boxes: intersects }] : [];
    });
    if (!candidates.length) continue;
    const tolerance = Math.min(.5, width * .025);
    const whole = candidates.filter(({ boxes }) => boxes.some((box) => box.left <= left + tolerance && box.left + box.width >= right - tolerance));
    if (whole.length === 1 && candidates.length === 1) {
      result.set(item, [{ start: 0, end: trimmed.length, link: whole[0].target }]);
    } else if (whole.length < 2 && item.dir !== 'ttb' && a > 0 && Math.abs(b) < a * .075 && Math.abs(c) < size * .15) {
      partial.push({ item, trimmed, left, right, baseline, direction: item.dir === 'rtl' ? -1 : 1, candidates });
    }
  }
  if (!partial.length) return result;
  const lines = glyphBands(view, await readGlyphs());
  if (!lines.size) return result;
  for (const run of partial) {
    const spans = characterSpans(run, lines);
    if (spans) result.set(run.item, spans);
  }
  return result;
}
