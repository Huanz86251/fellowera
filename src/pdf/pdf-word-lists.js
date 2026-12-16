import { readingLayout } from './layout.js';
import { wordBoxUnion, wordTagRegion } from './pdf-word-tags.js';

const declaredFormats = new Map([
  ['Decimal', 'decimal'], ['UpperRoman', 'upperRoman'], ['LowerRoman', 'lowerRoman'],
  ['UpperAlpha', 'upperLetter'], ['LowerAlpha', 'lowerLetter'],
  ['Disc', 'bullet'], ['Circle', 'bullet'], ['Square', 'bullet'], ['Unordered', 'bullet'],
]);
const orderedFormats = ['decimal', 'upperRoman', 'lowerRoman', 'upperLetter', 'lowerLetter'];
const bullet = /^[•◦●○▪▫■□∙·‣⁃–—-]$/u;
const roman = /^(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u;
const romanWeights = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

function ordinal(token, format) {
  if (format === 'decimal') return /^(?:0|[1-9][0-9]{0,5})$/u.test(token) ? Number(token) : null;
  const upper = format.startsWith('upper');
  if (token !== (upper ? token.toUpperCase() : token.toLowerCase())) return null;
  const value = token.toUpperCase();
  if (format.endsWith('Letter')) return /^[A-Z]$/u.test(value) ? value.charCodeAt(0) - 64 : null;
  if (!roman.test(value)) return null;
  return [...value].reduce((number, letter, index) => {
    const weight = romanWeights[letter];
    return number + (weight < (romanWeights[value[index + 1]] ?? 0) ? -weight : weight);
  }, 0);
}

function orderedMarker(label, format, requirePunctuation) {
  const match = /^(?<prefix>[(\[（]?)(?<token>[0-9A-Za-z]+)(?<suffix>[.)\]）、．]?)$/u.exec(label);
  if (!match) return null;
  const { prefix, token, suffix } = match.groups;
  if ((prefix === '(' && suffix !== ')') || (prefix === '[' && suffix !== ']') ||
      (prefix === '（' && suffix !== '）') || (!prefix && suffix === ']') || (requirePunctuation && !suffix)) return null;
  const number = ordinal(token, format);
  return number == null ? null : { number, prefix, suffix };
}

export function wordListMarkerOptions(label) {
  if (bullet.test(label)) return [{ format: 'bullet', marker: label, number: null }];
  return orderedFormats.flatMap((format) => {
    const mark = orderedMarker(label, format, true);
    return mark ? [{ format, ...mark }] : [];
  });
}

export function sameWordListStyle(first, second) {
  return first.format === second.format && first.marker === second.marker && first.prefix === second.prefix && first.suffix === second.suffix;
}

function listPattern(items, scheme) {
  const declared = declaredFormats.get(scheme);
  const labels = items.map(({ label }) => label);
  if ((!scheme || scheme === 'Layout' || declared === 'bullet') && labels.every((label) => bullet.test(label) && label === labels[0])) {
    return { format: 'bullet', marker: labels[0], numbers: items.map(() => null) };
  }
  const formats = declared && declared !== 'bullet' ? [declared] : !scheme ? ['decimal'] :
    scheme === 'Ordered' || scheme === 'Layout' ? (items.length > 1 ? orderedFormats : ['decimal']) : [];
  for (const format of formats) {
    const values = labels.map((label) => orderedMarker(label, format, !declared));
    const first = values[0];
    if (!first || !values.every((value, index) => value && value.prefix === first.prefix && value.suffix === first.suffix &&
      (!index || value.number === values[index - 1].number + 1))) continue;
    return { format, prefix: first.prefix, suffix: first.suffix, numbers: values.map(({ number }) => number) };
  }
  return null;
}

export function makeWordList(id, items, scheme) {
  const pattern = listPattern(items, scheme);
  if (!pattern) return null;
  const { numbers, ...style } = pattern;
  return { kind: 'list', id, ...style, items: items.map((item, index) => ({ ...item, number: numbers[index] })) };
}

function wordListParagraphs(place, marked, view, project, used, occupied) {
  const { region } = wordTagRegion(view, undefined, place.rectangles);
  const runs = marked.take(place.marks, region, used, occupied);
  if (!runs?.length) return null;
  const layout = readingLayout(runs, view.width, project, { retainRuns: true, detectColumns: false });
  if (layout.truncated || !layout.blocks.length || layout.blocks.some(({ parts }) => !parts)) return null;
  return layout.blocks.map(({ text, rtl, parts }) => ({ kind: 'paragraph', text, rtl, parts }));
}

function recoverList(list, marked, view, project, used, occupied) {
  const items = [];
  for (const { label, parts } of list.items) {
    const labels = wordListParagraphs(label, marked, view, project, used, occupied);
    if (labels?.length !== 1 || labels[0].rtl || labels[0].parts.some(({ link }) => link)) return null;
    const body = [];
    for (const part of parts) {
      if (part.kind === 'list') {
        const nested = recoverList(part, marked, view, project, used, occupied);
        if (!nested) return null;
        body.push(nested);
      } else {
        const paragraphs = wordListParagraphs(part, marked, view, project, used, occupied);
        if (!paragraphs) return null;
        body.push(...paragraphs);
      }
    }
    items.push({ label: labels[0].text.trim(), body });
  }
  return makeWordList(list.id, items, list.scheme);
}

export function recoverWordLists(fragments, marked, view, project, isUsed) {
  const blocks = [];
  const used = new Set();
  let review = Boolean(fragments?.length && !marked);
  if (!marked) return { blocks, used, review };
  const occupied = (item) => used.has(item) || isUsed(item);
  for (const fragment of fragments ?? []) {
    const claims = new Set();
    const list = recoverList(fragment, marked, view, project, claims, occupied);
    if (!list) { review = true; continue; }
    const area = wordBoxUnion([...claims].map(marked.bounds));
    if (!area?.width || !area.height) { review = true; continue; }
    for (const item of claims) used.add(item);
    blocks.push({ ...list, area });
  }
  return { blocks, used, review };
}

export function* wordListContent(list) {
  for (const { label, body } of list.items) {
    yield { text: label };
    for (const block of body) {
      if (block.kind === 'list') yield* wordListContent(block);
      else yield block;
    }
  }
}
