import { readingLayout } from './layout.js';
import { removeRecognizedCjkSpacing } from './ocr.js';
import { recoverLayoutWordLists } from './pdf-word-list-layout.js';
import { wordListContent } from './pdf-word-lists.js';
import { runInTableArea } from './table-grid.js';

const markerConfidence = 45;

// The first visible ink can sit inside an opening mark's full character width.
export const scanBodyInset = (text, size) => /^[“‘「『《〈（【]/u.test(text) ? size * .45 : 0;

function scanMarker(run, label, reserved) {
  const { word } = run.item;
  if (!Number.isFinite(word.confidence) || word.confidence < markerConfidence ||
      reserved.some((area) => runInTableArea(word, area))) return null;
  if (label !== '.') return label;
  const { width, height, baseline, y } = word;
  const lift = baseline - y - height / 2;
  // OCR can return a period for a printed round bullet. Check its ink position before inferring the marker.
  return run.text === label && lift >= run.size * .24 && lift <= run.size * .52 &&
    height >= run.size * .16 && height <= run.size * .4 && width >= height * .65 && width <= height * 1.45 ? '•' : null;
}

function cleanScanParagraph(block) {
  const text = removeRecognizedCjkSpacing(block.text);
  if (text !== block.text) {
    block.text = text;
    block.parts = [{ text }];
  }
}

const withoutSpace = (text) => text.replace(/\s+/gu, '');
const paragraphText = (blocks) => removeRecognizedCjkSpacing(blocks.map(({ text }) => text).join(' '));

// Refine an OCR paragraph only at a measured separator with equivalent wording.
export function refineScanParagraphs(original, candidate) {
  if (!candidate.some(({ startParagraph }) => startParagraph)) return original;
  const refined = [];
  let index = 0;
  for (const { text } of original) {
    const blocks = [];
    const length = withoutSpace(text).length;
    let consumed = 0;
    while (consumed < length) {
      const block = candidate[index++];
      if (!block?.text) return original;
      consumed += withoutSpace(block.text).length;
      blocks.push(block);
    }
    if (paragraphText(blocks) !== text) return original;
    let start = 0;
    for (let end = 1; end <= blocks.length; end++) {
      if (end < blocks.length && !blocks[end].startParagraph) continue;
      refined.push(end - start === 1 ? blocks[start] :
        { kind: 'paragraph', text: paragraphText(blocks.slice(start, end)) });
      start = end;
    }
  }
  return index === candidate.length ? refined : original;
}

export function scanWordLayout(words, view, number, {
  insertions = [], inferLists = true, reserved = [], literalParagraphs = false,
} = {}) {
  const items = words.map((word) => {
    const { text, x, baseline, height, lineHeight, width } = word;
    const size = lineHeight ?? height;
    return { str: text + ' ', width, transform: [size, 0, 0, size, x, view.height - baseline], word };
  });
  const transformLines = inferLists || literalParagraphs ? (lines, size) => recoverLayoutWordLists(lines, size, number, {
    inferLists, literalParagraphs,
    readMarker: (run, label) => scanMarker(run, label, reserved),
    inlineMarkers: true,
    bodyInset: (run) => scanBodyInset(run.text, run.size),
  }) : undefined;
  const { blocks, truncated } = readingLayout(items, view.width, undefined, { retainRuns: true, insertions, transformLines });
  for (const block of blocks) {
    if (block.kind === 'list') {
      for (const paragraph of wordListContent(block)) cleanScanParagraph(paragraph);
    } else if (typeof block.text === 'string') cleanScanParagraph(block);
  }
  return { blocks, truncated };
}
