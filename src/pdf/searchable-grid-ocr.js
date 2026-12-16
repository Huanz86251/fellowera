import { pageRunLimit } from './layout.js';
import { ocrLowConfidence, ocrReviewWords } from './ocr-review.js';
import { scanRegionLimit } from './searchable-regions.js';
import { runInTableArea, tableColumnLimit, tableContainsBox, tableRowLimit } from './table-grid.js';
import { measuredCellSides } from './table-merge-boundaries.js';

export function completeSearchableGrids(rulings, scale) {
  const grids = [];
  for (const grid of rulings.slice(0, scanRegionLimit)) {
    const { columns, rows, strokes } = grid;
    if (columns.length < 3 || rows.length < 3 || columns.length > tableColumnLimit + 1 || rows.length > tableRowLimit + 1 ||
        columns.length !== strokes.vertical.length || rows.length !== strokes.horizontal.length) continue;
    const sides = measuredCellSides(grid, scale);
    const cells = columns.slice(1);
    if (!rows.slice(1).every((_, row) => cells.every((_, col) => sides(row, col) === 4))) continue;
    grids.push({ strokes, area: { x: columns[0], y: rows[0],
      width: columns.at(-1) - columns[0], height: rows.at(-1) - rows[0] } });
  }
  return grids;
}

const compactText = (text) => text.replace(/\s+/gu, '').normalize('NFC');

function groupedWords(reading, raster, areas) {
  const { width, height } = raster;
  const words = ocrReviewWords(reading.blocks, width, height, pageRunLimit) ?? [];
  if (compactText(reading.text) !== compactText(words.map(({ text }) => text).join(''))) return null;
  const outside = [];
  const contained = areas.map(() => []);
  for (const word of words) {
    const index = areas.findIndex((area) => runInTableArea(word, area));
    (index === -1 ? outside : contained[index]).push(word);
  }
  return { outside, contained };
}

function retainedWords(original, candidate) {
  const remaining = new Map();
  for (const word of candidate) {
    const key = word.text.normalize('NFC');
    if (!remaining.has(key)) remaining.set(key, []);
    remaining.get(key).push(word);
  }
  return original.every((word) => {
    const matches = remaining.get(word.text.normalize('NFC'));
    const index = matches?.findIndex((match) => {
      const tolerance = Math.max(2, Math.min(word.height, match.height) * .25);
      return Math.abs(word.x - match.x) <= tolerance && Math.abs(word.baseline - match.baseline) <= tolerance;
    });
    if (!(index >= 0)) return false;
    matches.splice(index, 1);
    return true;
  });
}

const trusted = ({ confidence }) => confidence >= ocrLowConfidence;
const evidenceWord = (word) => trusted(word) && /[\p{L}\p{N}]/u.test(word.text);

export function improvesSearchableGrid(original, candidate, grids, raster, ratio) {
  if (!candidate.pdf?.byteLength || !candidate.text) return false;
  const areas = grids.map(({ area: { x, y, width, height } }) =>
    ({ x: x * ratio, y: y * ratio, width: width * ratio, height: height * ratio }));
  const before = groupedWords(original, raster, areas);
  const after = groupedWords(candidate, raster, areas);
  if (!before || !after || before.outside.length !== after.outside.length || !retainedWords(before.outside, after.outside)) return false;
  let gained = false;
  for (const [index, words] of before.contained.entries()) {
    const next = after.contained[index];
    if (next.some((word) => !tableContainsBox(areas[index], word)) || !retainedWords(words.filter(trusted), next)) return false;
    const change = next.filter(evidenceWord).length - words.filter(evidenceWord).length;
    if (change < 0) return false;
    gained ||= change > 0;
  }
  return gained;
}
