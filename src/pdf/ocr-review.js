import { recognitionPreview, removeRecognizedCjkSpacing, scanWords } from './ocr.js';

export const ocrReviewWordLimit = 200_000;
export const ocrCorrectionLength = 1024;
export const ocrLowConfidence = 75;
export const ocrWordKey = (page, region, index) => page + ':' + region + ':' + index;
export const ocrWordText = (page, region, index, word, edits) => edits.get(ocrWordKey(page, region, index)) ?? word.text;

const correctionText = (value) => value.trim().normalize('NFC');

function previewWord(page, region, index, word, edits) {
  const value = edits.get(ocrWordKey(page, region, index));
  return value === undefined ? word.text : correctionText(value);
}

export function checkedOcrCorrection(value) {
  if (typeof value !== 'string' || value.length > ocrCorrectionLength || /[\u0000-\u001F\u007F]/u.test(value)) {
    throw new Error('A corrected word must be one line of up to 1,024 characters.');
  }
  return correctionText(value);
}

export function ocrReviewWords(blocks, width, height, remaining) {
  const words = scanWords(blocks, { x: 0, y: 0 }, 1);
  if (!words.length || words.length > remaining || words.some((word) =>
    ![word.x, word.y, word.width, word.height, word.baseline].every(Number.isFinite) ||
    word.x < 0 || word.y < 0 || word.x + word.width > width + 2 || word.y + word.height > height + 2)) {
    return null;
  }
  return words;
}

export function englishOcrCommaWords(words, text) {
  if (!words?.length || !text.includes('，') || /[^\x20-\x7e\t\r\n，]/u.test(text)) return null;
  const compact = (value) => value.replace(/\s+/gu, '');
  // Replace the native layer only when all recognized characters are accounted
  // for in the positioned word list. Leave mixed-language regions unchanged.
  if (compact(words.map((word) => word.text).join('')) !== compact(text)) return null;
  const updated = words.map((word, index) => {
    const previous = words[index - 1];
    const next = words[index + 1];
    if (previous?.line === word.line && next?.line !== word.line && /[a-z]/iu.test(previous.text) &&
      /^[a-z]+(?:['-][a-z]+)*，$/iu.test(word.text)) return { ...word, text: word.text.slice(0, -1) + ',' };
    return word;
  });
  return updated.some((word, index) => word !== words[index]) && updated.every((word) => !word.text.includes('，')) ? updated : null;
}

// Join adjoining Han words on the same source line for native selection.
// A wide gap can be a real column boundary and retains its space.
export function joinRecognizedCjkWords(words) {
  const runs = [];
  for (const word of words) {
    const text = removeRecognizedCjkSpacing(word.text);
    const previous = runs.at(-1);
    if (previous && previous.line === word.line && word.x >= previous.x &&
      word.x - previous.x - previous.width <= Math.min(previous.height, word.height) * .65 &&
      removeRecognizedCjkSpacing(previous.text + ' ' + text) === previous.text + text) {
      const y = Math.min(previous.y, word.y);
      runs[runs.length - 1] = { ...previous, text: previous.text + text, y,
        width: Math.max(previous.width, word.x + word.width - previous.x),
        height: Math.max(previous.y + previous.height, word.y + word.height) - y,
        baseline: Math.max(previous.baseline, word.baseline) };
    } else runs.push({ ...word, text });
  }
  return runs;
}

export function reviewedRegionText(page, region, edits) {
  const values = [];
  for (const [index, word] of (region.words ?? []).entries()) {
    const text = previewWord(page, region.id, index, word, edits);
    if (!text.trim()) continue;
    const previous = values.at(-1);
    const gap = previous ? word.line === previous.line ? ' ' : '\n' : '';
    values.push({ line: word.line, text: gap + text });
  }
  return removeRecognizedCjkSpacing(values.map(({ text }) => text).join(''));
}

// Rebuilding a different region replays this layer too. Its original whitespace
// distinguishes real word breaks from padding inserted by the OCR engine.
export function retainOcrText(text) {
  const excerpt = recognitionPreview(text);
  return excerpt.truncated ? { ...excerpt, fullText: new Blob([text]) } : excerpt;
}

export async function originalOcrLayer(page, region) {
  const layer = new Uint8Array(await region.layer.arrayBuffer());
  const prose = region.fullText ? await region.fullText.text() : region.preview;
  return { page, layer, corners: region.corners, prose };
}

export function reviewedPagePreview(entry, edits) {
  if (!entry.review?.length) return { preview: entry.preview, truncated: entry.truncated };
  let text = '';
  for (const [index, region] of entry.review.entries()) {
    if (index) text += '\n\n';
    // Positioned words can omit paragraph breaks. Replay the original unless this region changes.
    const changed = edits?.size && region.words?.some((word, i) => previewWord(entry.page, region.id, i, word, edits) !== word.text);
    text += changed ? reviewedRegionText(entry.page, region, edits) : region.preview;
    const result = recognitionPreview(text);
    if (result.truncated || (!changed && region.truncated)) return { preview: result.preview, truncated: true };
  }
  return { preview: text, truncated: false };
}

export function changedOcrRegions(result, edits) {
  const changed = [];
  const matched = new Set();
  for (const page of result.pages) for (const region of page.review ?? []) {
    let updated = false;
    const words = region.words?.map((word, index) => {
      const key = ocrWordKey(page.page, region.id, index);
      if (!edits.has(key)) return word;
      matched.add(key);
      const text = checkedOcrCorrection(edits.get(key));
      updated ||= text !== word.text;
      return { ...word, text };
    });
    if (updated) changed.push({ page: page.page, region, words });
  }
  if (matched.size !== edits.size) throw new Error('A correction no longer belongs to this recognition result.');
  return changed;
}
