import { databaseRelationText } from './database-links.js';
import { visibleDiagramObjects } from './layers.js';
import { shapeMap } from './model.js';

function searchableText(text) {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

export function foldDrawingText(text, locale) {
  return locale === 'tr' || locale?.startsWith('tr-') ? text.toLocaleLowerCase('tr') : text.toLowerCase();
}

export function drawingSearchText(text, matchCase = false, locale) {
  const value = searchableText(text);
  return matchCase ? value : foldDrawingText(value, locale);
}

function sourceOffset(value, offset, locale) {
  let source = 0;
  let folded = 0;
  for (const character of value) {
    folded += foldDrawingText(character, locale).length;
    if (folded > offset) break;
    source += character.length;
  }
  return source;
}

function matchExcerpt(text, needle, locale) {
  if (!text) return '';
  const value = searchableText(text);
  const folded = foldDrawingText(value, locale);
  const at = folded.indexOf(needle);
  if (at < 0) return '';
  const lengthChanged = folded.length !== value.length;
  const start = lengthChanged ? sourceOffset(value, at, locale) : at;
  const foldedEnd = at + needle.length;
  const matchEnd = lengthChanged ? sourceOffset(value, foldedEnd, locale) : foldedEnd;
  const from = Math.max(0, start - 28);
  const end = Math.min(value.length, matchEnd + 54);
  return (from ? '…' : '') + value.slice(from, end) + (end < value.length ? '…' : '');
}

function matchDrawingObject(item, nodes, needle, locale) {
  const label = matchExcerpt(item.label, needle, locale);
  if (label) return { field: 'label', excerpt: label };
  const note = matchExcerpt(item.note, needle, locale);
  if (note) return { field: 'note', excerpt: note };
  const relation = matchExcerpt(databaseRelationText(item, nodes), needle, locale);
  if (relation) return { field: 'relation', excerpt: relation };
  if (item.kind === 'table') {
    for (const row of item.preview.cells) {
      for (const cell of row) {
        const excerpt = matchExcerpt(cell, needle, locale);
        if (excerpt) return { field: 'cell', excerpt };
      }
    }
  }
  if (item.lanePool) {
    for (const band of [...item.lanePool.lanes, ...(item.lanePool.phases ?? [])]) {
      const excerpt = matchExcerpt(band.name, needle, locale);
      if (excerpt) return { field: 'band', excerpt };
    }
  }
  return null;
}

export function findDrawingText(pages, text, pageId, locale) {
  const needle = drawingSearchText(text, false, locale);
  if (!needle) return [];
  const results = [];
  for (const page of pages) {
    if (pageId && page.id !== pageId) continue;
    const objects = visibleDiagramObjects(page.objects, page.layers);
    const nodes = shapeMap(objects);
    for (const item of objects) {
      const match = matchDrawingObject(item, nodes, needle, locale);
      if (match) results.push({ ...match, pageId: page.id, pageName: page.name, itemId: item.id });
    }
  }
  return results;
}
