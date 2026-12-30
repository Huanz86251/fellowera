import { graphemeSegments } from '../shared/text-segments.js';
import { editableDiagramIds } from './layers.js';
import { diagramLabelLength, maxDiagramLabel, maxDiagramNote, withEditedLabel } from './model.js';
import { maxLaneName } from './swimlanes.js';
import { drawingSearchText, foldDrawingText } from './drawing-find.js';


function replacementRanges(value, needle, matchCase, locale) {
  if (!needle || !drawingSearchText(value, matchCase, locale).includes(needle)) return [];
  if (/^[\x20-\x7e]+$/u.test(value) && !value.includes('  ')) {
    const ranges = [];
    const text = matchCase ? value : foldDrawingText(value, locale);
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) ranges.push([at, at + needle.length]);
    return ranges;
  }
  const parts = [];
  for (const { segment, index } of graphemeSegments(value)) {
    const end = index + segment.length;
    const space = /^\s+$/u.test(segment);
    if (space && parts.at(-1)?.value === ' ') parts.at(-1).end = end;
    else parts.push({ start: index, end, value: space ? ' ' : segment.normalize('NFC') });
  }
  const starts = new Map();
  const ends = new Map();
  const normalized = parts.map(({ value }) => value).join('');
  const text = matchCase ? normalized : foldDrawingText(normalized, locale);
  let offset = 0;
  for (const part of parts) {
    starts.set(offset, part.start);
    offset += (matchCase ? part.value : foldDrawingText(part.value, locale)).length;
    ends.set(offset, part.end);
  }
  const ranges = [];
  let at = text.indexOf(needle);
  while (at !== -1) {
    const end = at + needle.length;
    if (starts.has(at) && ends.has(end)) {
      ranges.push([starts.get(at), ends.get(end)]);
      at = text.indexOf(needle, end);
    } else {
      at = text.indexOf(needle, at + 1);
    }
  }
  return ranges;
}

function replaceRanges(value, ranges, replacement) {
  let out = '';
  let start = 0;
  for (const [left, right] of ranges) {
    out += value.slice(start, left) + replacement;
    start = right;
  }
  return out + value.slice(start);
}

function replacementFields(item, includeNotes) {
  const fields = [];
  if (item.kind !== 'image' && item.label) fields.push({ kind: 'label', value: item.label, limit: maxDiagramLabel });
  if (item.lanePool) {
    for (const list of ['lanes', 'phases']) {
      for (const band of item.lanePool[list] ?? []) fields.push({ kind: list, bandId: band.id, value: band.name, limit: maxLaneName });
    }
  }
  if (includeNotes && item.note) fields.push({ kind: 'note', value: item.note, limit: maxDiagramNote });
  if (includeNotes && item.databaseRelation?.note) fields.push({ kind: 'relation-note', value: item.databaseRelation.note, limit: maxDiagramNote });
  return fields;
}

function replacementResult(field, ranges, replacement) {
  const { before, bandId, kind, limit } = field;
  const length = ranges.reduce((size, [start, end]) => size + replacement.length - (end - start), before.length);
  if (bandId === undefined && length > (kind === 'label' ? 2 * limit : limit)) {
    return { after: null, issue: 'length', count: ranges.length, at: ranges[0][0] };
  }
  const result = replaceRanges(before, ranges, replacement);
  const after = bandId === undefined ? result : result.trim();
  const resultLength = kind === 'label' ? diagramLabelLength(after) : after.length;
  if (bandId === undefined && resultLength > limit) return { after: null, issue: 'length', count: ranges.length, at: ranges[0][0] };
  const issue = resultLength > limit ? 'length' : bandId !== undefined && !after ? 'empty' : null;
  return { after, issue, count: ranges.length, at: ranges[0][0] };
}

export function planDrawingReplacement(pages, {
  text, replacement, scope, pageId, selection, includeNotes = false, matchCase = false, locale,
}) {
  const needle = drawingSearchText(text, matchCase, locale);
  if (!needle) return [];
  const results = [];
  for (const page of pages) {
    if (scope !== 'all' && page.id !== pageId) continue;
    const eligible = editableDiagramIds(page.objects, page.layers);
    for (const item of page.objects) {
      if (!eligible.has(item.id) || (scope === 'selection' && !selection.has(item.id))) continue;
      for (const field of replacementFields(item, includeNotes)) {
        const { kind, value: before, limit, bandId } = field;
        const ranges = replacementRanges(before, needle, matchCase, locale);
        if (!ranges.length) continue;
        const base = { key: [page.id, item.id, kind, bandId ?? ''].join('/'), pageId: page.id, pageName: page.name,
          itemId: item.id, label: item.label, kind, bandId, before, limit, occurrences: ranges.length };
        const result = replacementResult(base, ranges, replacement);
        if (before !== result.after) results.push({ ...base, ...result });
      }
    }
  }
  return results;
}

export function selectDrawingReplacement(entry, { text, replacement, matchCase, locale }, occurrence) {
  const ranges = replacementRanges(entry.before, drawingSearchText(text, matchCase, locale), matchCase, locale);
  const range = ranges[occurrence - 1];
  if (!range) return entry;
  const result = replacementResult(entry, [range], replacement);
  return { ...entry, ...result, issue: result.issue ?? (entry.before === result.after ? 'same' : null) };
}

function replaceField(item, { kind, bandId, after }) {
  if (kind === 'relation-note') return { ...item, databaseRelation: { ...item.databaseRelation, note: after } };
  if (kind === 'label') return withEditedLabel(item, after);
  if (bandId === undefined) return { ...item, [kind]: after };
  return { ...item, lanePool: { ...item.lanePool, [kind]: item.lanePool[kind].map((band) =>
    band.id === bandId ? { ...band, name: after } : band) } };
}

export function applyDrawingReplacement(pages, changes) {
  const pending = new Map();
  for (const entry of changes) {
    if (entry.issue) return null;
    if (!pending.has(entry.pageId)) pending.set(entry.pageId, new Map());
    const items = pending.get(entry.pageId);
    if (!items.has(entry.itemId)) items.set(entry.itemId, []);
    items.get(entry.itemId).push(entry);
  }
  const changed = new Map();
  for (const page of pages) {
    const rows = pending.get(page.id);
    if (!rows) continue;
    const eligible = editableDiagramIds(page.objects, page.layers);
    const objects = [];
    for (const item of page.objects) {
      const fields = rows.get(item.id);
      if (!fields) { objects.push(item); continue; }
      const available = replacementFields(item, true);
      if (!eligible.has(item.id) || fields.some(({ kind, bandId, before, after }) =>
        !available.some((field) => field.kind === kind && field.bandId === bandId && field.value === before &&
          typeof after === 'string' && (kind === 'label' ? diagramLabelLength(after) : after.length) <= field.limit &&
          (bandId === undefined || Boolean(after.trim()))))) return null;
      objects.push(fields.reduce(replaceField, item));
      rows.delete(item.id);
    }
    if (rows.size) return null;
    pending.delete(page.id);
    changed.set(page.id, objects);
  }
  return pending.size ? null : changed;
}
