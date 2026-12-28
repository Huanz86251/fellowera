import { removeRecognizedCjkSpacing, scanOcrBox, scanWords } from './ocr.js';
import { tableContainsBox } from './table-grid.js';
import { overlapArea } from './viewport.js';

const normalizeLine = (text) => removeRecognizedCjkSpacing(text.replace(/\s+/gu, ' ').trim());
const visibleText = (text) => text.replace(/\s+/gu, '');
const hanText = /^\p{Script=Han}+$/u;
const blockLines = (result) => (result?.blocks ?? []).flatMap((block) =>
  (block.paragraphs ?? []).flatMap((paragraph) => paragraph.lines ?? []));

function enclosingBox(previous, box) {
  if (!previous) return box;
  const x = Math.min(previous.x, box.x);
  const y = Math.min(previous.y, box.y);
  return { x, y, width: Math.max(previous.x + previous.width, box.x + box.width) - x,
    height: Math.max(previous.y + previous.height, box.y + box.height) - y };
}

function startsWithHanLabel(cell) {
  const first = cell?.sourceRuns?.[0]?.run;
  return !cell?.crossing && first?.confidence >= 88 && hanText.test(first.text);
}

export function uncertainScanLabel(cell, above, below) {
  const runs = cell.sourceRuns.map(({ run }) => run);
  const [label, value] = runs;
  if (!value || runs.some((run) => run.line !== label.line)) return undefined;
  if (runs.length === 2 && label.confidence < 76 && value.confidence >= 88 &&
      /^[A-Za-z]{2,8}$/u.test(label.text) && /^\d+[.,]\d+$/u.test(value.text)) {
    // A Latin-looking outlier between two clear Han labels merits a second look
    // within the table's review band. Both crop reads still have to agree.
    if (label.confidence < 65 || (startsWithHanLabel(above) && startsWithHanLabel(below))) return { label, value };
  }
  if (!runs.every((run) => hanText.test(run.text))) return undefined;
  const low = runs.findIndex((run) => run.confidence < 75);
  if (low <= 0 || low >= runs.length - 1 || [...runs[low].text].length !== 1 ||
      runs.some((run, index) => index !== low && !(run.confidence >= 75))) return undefined;
  return { label: runs[low], runs, low };
}

function matchesScanBounds(a, b) {
  const sizes = [a.width * a.height, b.width * b.height];
  return Math.min(...sizes) >= Math.max(...sizes) * .55 && overlapArea(a, b) >= Math.min(...sizes) * .8;
}

function rereadHanGlyph(words, { label, runs, low }) {
  if (words.length !== runs.length || words.some((word, index) => !matchesScanBounds(word, runs[index]) ||
      index !== low && word.text !== runs[index].text)) return undefined;
  const next = words[low];
  if (!(next.confidence >= 80) || [...next.text].length !== 1 || !hanText.test(next.text) || next.text === label.text) return undefined;
  return { ...label, text: next.text };
}

export function rereadScanLabel(result, area, cellBox, original) {
  if (!(result?.confidence >= 88)) return undefined;
  const origin = { x: area.x + result.origin.x, y: area.y + result.origin.y };
  const words = scanWords(result.blocks, origin, result.scale);
  if (words.some((word) => word.line !== words[0].line || !tableContainsBox(cellBox, word)) ||
      words.map((word) => word.text).join('') !== visibleText(result.text ?? '')) return undefined;
  if (original.runs) return rereadHanGlyph(words, original);
  const { label, value } = original;
  const number = words.pop();
  if (number?.text !== value.text || !(number.confidence >= 88) || !matchesScanBounds(number, value)) return undefined;
  if (!words.length || words.some((word) => !(word.confidence >= 85) || !hanText.test(word.text))) return undefined;
  const text = words.map((word) => word.text).join('');
  const box = words.reduce(enclosingBox, undefined);
  if (box.x >= value.x || !matchesScanBounds(box, label)) return undefined;
  return { ...label, text };
}

function originalLines({ text, sourceRuns }) {
  let offset = 0, runIndex = 0;
  return text.split('\n').map((line) => {
    const end = offset + line.length;
    let box;
    const runs = [];
    while (runIndex < sourceRuns.length && sourceRuns[runIndex].offset < end) {
      const { run } = sourceRuns[runIndex++];
      box = enclosingBox(box, run);
      runs.push(run);
    }
    offset = end + 1;
    return { text: normalizeLine(line), raw: line, box, runs };
  });
}

function correspondingLine(a, b) {
  const overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlap >= Math.min(a.height, b.height) * .55;
}

export function overlappingScanFragment(cell) {
  const lines = originalLines(cell);
  const reliable = (line) => line?.box && line.runs.some(({ confidence }) => confidence >= 76);
  return lines.findIndex(({ box, runs }, index) => {
    const before = lines[index - 1], after = lines[index + 1];
    return box && runs.length === 1 && runs[0].confidence < 25 && reliable(before) && reliable(after) &&
      correspondingLine(box, before.box) && correspondingLine(box, after.box) && !correspondingLine(before.box, after.box);
  });
}

function rereadLine(line, { origin, scale, cellBox, uncoveredInk }) {
  const text = normalizeLine(line.text ?? '');
  if (!text) return undefined;
  let box, evidence;
  let end = 0, retained = '';
  const additions = [];
  const glyphs = [];
  for (const word of line.words ?? []) for (const symbol of word.symbols ?? []) {
    const glyph = symbol.text?.trim();
    if (!glyph) continue;
    const start = text.indexOf(glyph, end);
    if (start < 0 || /\S/u.test(text.slice(end, start))) return undefined;
    const bounds = scanOcrBox(symbol.bbox, origin, scale);
    if (!bounds || !tableContainsBox(cellBox, bounds)) return undefined;
    box = enclosingBox(box, bounds);
    retained += text.slice(end, start);
    end = start + glyph.length;
    const ink = symbol.confidence >= 88 && uncoveredInk(bounds);
    glyphs.push({ start, end, bounds, confidence: symbol.confidence, ink });
    if (ink) {
      evidence = enclosingBox(evidence, ink);
      additions.push({ start, end });
    } else retained += glyph;
  }
  if (!box || /\S/u.test(text.slice(end))) return undefined;
  return { text, retained: normalizeLine(retained), box, evidence, additions, glyphs };
}

export function scanCellSuggestion(result, area, cell, cellBox, uncoveredInk) {
  if (!(result?.confidence >= 88) || !result.blocks?.length ||
      visibleText(result.text ?? '') === visibleText(cell.text)) return undefined;
  const original = originalLines(cell);
  if (original.some(({ box }) => !box)) return undefined;

  const origin = { x: area.x + result.origin.x, y: area.y + result.origin.y };
  let at = 0, offset = 0, previousLine, evidence;
  const lines = [], additions = [];
  for (const line of blockLines(result)) {
    const read = rereadLine(line, { origin, scale: result.scale, cellBox, uncoveredInk });
    if (!read || previousLine && (read.box.y <= previousLine.y || correspondingLine(previousLine, read.box))) return undefined;
    previousLine = read.box;
    if (read.retained) {
      const expected = original[at++];
      if (!expected || read.retained !== expected.text || !correspondingLine(expected.box, read.box)) return undefined;
    } else if (original.some(({ box }) => correspondingLine(box, read.box))) {
      return undefined;
    }
    if (read.evidence) evidence = enclosingBox(evidence, read.evidence);
    additions.push(...read.additions.map(({ start, end }) => ({ start: offset + start, end: offset + end })));
    lines.push(read.text);
    offset += read.text.length + 1;
  }
  if (!evidence || at !== original.length) return undefined;
  const text = lines.join('\n');
  if (visibleText(text) !== visibleText(result.text ?? '')) return undefined;
  return { ...evidence, original: cell.text, suggestion: { text, additions } };
}

export function scanCellCorrection({ first, repeat, area, cell, cellBox, fragment, uncoveredInk }) {
  if (!(repeat?.confidence >= 88)) return undefined;
  const original = originalLines(cell).filter((_, index) => index !== fragment);
  const lines = blockLines(repeat);
  const textLines = lines.map((line) => normalizeLine(line.text ?? ''));
  if (lines.length !== original.length || textLines.some((text) => !text) ||
      blockLines(first).map((line) => normalizeLine(line.text ?? '')).join('\n') !== textLines.join('\n')) return undefined;
  const origin = { x: area.x + repeat.origin.x, y: area.y + repeat.origin.y };
  const acceptedLines = [];
  let changed, previousBox, offset = 0;
  for (const [index, line] of lines.entries()) {
    const read = rereadLine(line, { origin, scale: repeat.scale, cellBox, uncoveredInk });
    const expected = original[index];
    if (!read || !expected.box || !correspondingLine(read.box, expected.box) ||
        previousBox && (read.box.y <= previousBox.y || correspondingLine(read.box, previousBox))) return undefined;
    previousBox = read.box;
    const preserved = read.text === expected.text;
    if (!preserved) {
      // Only offer a reviewed change to one Han line while preserving its reliable text.
      const start = read.text.indexOf(expected.text);
      if (changed || !/^\p{Script=Han}+$/u.test(read.text) || start < 0 ||
          start !== read.text.lastIndexOf(expected.text)) return undefined;
      const end = start + expected.text.length;
      let retained, evidence;
      for (const glyph of read.glyphs) {
        if (glyph.start >= start && glyph.end <= end) retained = enclosingBox(retained, glyph.bounds);
        else {
          if (!(glyph.confidence >= 88)) return undefined;
          if (glyph.ink) evidence = enclosingBox(evidence, glyph.ink);
        }
      }
      if (!retained || !evidence) return undefined;
      const overlap = Math.min(retained.x + retained.width, expected.box.x + expected.box.width) -
        Math.max(retained.x, expected.box.x);
      if (overlap < Math.min(retained.width, expected.box.width) * .55) return undefined;
      changed = { evidence, range: { start: offset, end: offset + read.text.length } };
    }
    const wording = preserved ? expected.raw : read.text;
    acceptedLines.push(wording);
    offset += wording.length + 1;
  }
  const text = acceptedLines.join('\n');
  if (!changed || visibleText(text) !== visibleText(repeat.text ?? '')) return undefined;
  return { ...changed.evidence, original: cell.text, suggestion: { text, additions: [changed.range], correction: true } };
}
