import { wrapPdfText } from './pdf-text-layout.js';

export const contentsEntryLimit = 5000;
export const contentsPageLimit = 200;
export const contentsLevels = 128;
export const contentsTextSizes = [10, 11, 12, 14, 16, 18];
export const defaultContentsOptions = Object.freeze({
  paper: 'match', textSize: 12, levels: contentsLevels, numbers: 'labels', offset: 0, bookmark: true,
});

// These are the scripts tested for the generated defaults.
const contentsFontScripts = new Set(['Latn', 'Cyrl', 'Hans', 'Hant', 'Jpan', 'Kore']);

export function contentsPrintLabels(locale, translate) {
  const { script } = new Intl.Locale(locale).maximize();
  const localized = contentsFontScripts.has(script);
  const label = (chinese, english) => localized ? translate(chinese, english) : english;
  return {
    title: label('目录', 'Table of contents'),
    folio: label('目录', 'Contents'),
    untitled: label('未命名书签', 'Untitled bookmark'),
  };
}

export const contentsText = (text) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();

export function selectContentsEntries(entries, levels, excluded) {
  const selected = new Set(), needed = new Set();
  for (let i = entries.length - 1; i >= 0; i--) {
    const { id, parentId, depth, availability } = entries[i];
    if (depth >= levels) continue;
    const include = availability === 'link' && !excluded.has(id) || availability === 'heading' && needed.has(id);
    if (include) selected.add(id);
    if (include || needed.has(id)) needed.add(parentId);
  }
  const displayed = new Map(), kept = [];
  for (const row of entries) {
    const parent = displayed.get(row.parentId) ?? null;
    if (!selected.has(row.id)) { displayed.set(row.id, parent); continue; }
    const entry = { ...row, parentId: parent?.id ?? null, depth: parent ? parent.depth + 1 : 0 };
    kept.push(entry);
    displayed.set(row.id, entry);
  }
  return kept;
}

function levelsForWidth(depth, width, size) {
  return Math.min(depth, Math.max(1, Math.floor(width * .2 / size))) * size;
}

export function planContentsPages({ entries, width, height, title, size, fontFor, digitFont, finalNumberDigits }) {
  const margin = Math.max(32, Math.min(56, width * .085));
  const innerWidth = width - margin * 2, right = width - margin;
  const titleFont = fontFor(title);
  const labelFontFor = (label) => finalNumberDigits ? digitFont : fontFor(label);
  const topSize = Math.min(24, size + 11), topLeading = topSize * 1.25;
  const titleLines = wrapPdfText(title, innerWidth, (line) => titleFont.widthOfTextAtSize(line, topSize), { keepClosingPunctuation: true });
  const first = height - margin - topSize - topLeading * (titleLines.length - 1) - 26 - size;
  const minimum = margin + 16 + size * .3;
  const leading = size * 1.42;
  const capacity = Math.floor((first - minimum) / leading) + 1;
  if (capacity < 3) throw new Error('The title leaves too little writing space. Choose larger paper, smaller text or a shorter title.');
  let labelWidth = finalNumberDigits ? Math.max(...Array.from('0123456789', (digit) =>
    digitFont.widthOfTextAtSize(digit, size))) * finalNumberDigits : 0;
  if (!finalNumberDigits) for (const { label } of entries) if (label) {
    labelWidth = Math.max(labelWidth, labelFontFor(label).widthOfTextAtSize(label, size));
  }
  labelWidth = Math.min(innerWidth * .28, labelWidth);
  const gap = Math.max(12, size * 1.35);
  const folioY = margin - 8;
  const pages = [];
  let page, cursor;
  function nextPage() {
    if (pages.length >= contentsPageLimit) throw new Error('The contents would exceed 200 pages. Select fewer bookmarks or use larger paper.');
    page = { blocks: [] };
    pages.push(page);
    cursor = first;
  }

  nextPage();
  for (const row of entries) {
    const x = margin + levelsForWidth(row.depth, innerWidth, size);
    const rowSize = row.depth === 0 ? size + .5 : size;
    const rowFont = fontFor(row.title);
    const measure = (line) => rowFont.widthOfTextAtSize(line, rowSize);
    const hasLabel = Boolean(row.destination);
    const labelFont = hasLabel ? labelFontFor(row.label) : null;
    const words = wrapPdfText(row.title, right - x - (hasLabel ? labelWidth + gap : 0), measure, { keepClosingPunctuation: true });
    const labels = !hasLabel ? [] : finalNumberDigits ? [''] : wrapPdfText(row.label, Math.max(labelWidth, 1),
      (line) => labelFont.widthOfTextAtSize(line, size));
    const length = Math.max(words.length, labels.length);
    const lines = Array.from({ length }, (_, i) => ({ text: words[i] ?? '', label: labels[i - length + labels.length],
      last: i === length - 1 }));
    let used = 0;
    while (used < lines.length) {
      const available = Math.floor((cursor - minimum) / leading) + 1;
      if (available <= 0 || !used && length <= capacity && available < length) {
        nextPage();
        continue;
      }
      const part = lines.slice(used, used + available);
      page.blocks.push({ row, x, baseline: cursor, rowSize, rowFont, labelFont, lines: part });
      cursor -= part.length * leading + size * .28;
      used += part.length;
    }
  }
  return { pages, width, height, titleLines, titleFont, topSize, topLeading, margin, right, folioY, leading };
}
