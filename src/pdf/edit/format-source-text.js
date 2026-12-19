import { PDFDict, PDFName, PDFRef, StandardFonts } from 'pdf-lib';
import { affineBounds, displayedPageFrame } from '../affine.js';
import { isStandardPdfFont, selectPdfTextFont, standardPdfFont } from '../pdf-text-layout.js';
import { assertTextPlacementSpace } from './paragraph-reflow.js';
import { replacementPreviewArea } from './replacement.js';
import { replacementSourceFont } from './replacement-source-font.js';

const cjkFace = 'NotoSansCJKsc-Regular';

export const formattingIssues = {
  lines: 'Select one visible line of original PDF text to format.',
  measured: 'The PDF could not verify the requested font and position after saving.',
  family: 'Choose a font family for this PDF text.',
  glyphs: 'This font style cannot draw the selected PDF text. Try upright, regular sans serif.',
  unchanged: 'The selected text already has this font and point size.',
  crop: 'The requested font would leave the visible PDF page. Try a smaller size.',
  tags: 'The requested font would leave its reading area. Try a smaller size.',
  annotations: 'The requested font would cover a link, note or form field.',
  content: 'The requested font would overlap nearby page content. Try a smaller size or a narrower font.',
  order: 'The formatted text could not be kept in its original reading order.',
};

function fontName(name) {
  const face = name.replace(/^[A-Z]{6}\+/u, '');
  return face.replace(/^(NotoSansCJKsc-Regular)-\d+$/u, cjkFace);
}

export function sourceTextColor(style) {
  if (style?.color === undefined) return;
  if (typeof style.color !== 'string' || !/^#[\da-f]{6}$/iu.test(style.color)) throw new Error(formattingIssues.measured);
  return [1, 3, 5].map(start => Number.parseInt(style.color.slice(start, start + 2), 16));
}

function colorHex(color) {
  return '#' + color.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
}

async function requestedFace(pdf, line, formatStyle, anchor, previous, signal, base, originalPage) {
  if (!formatStyle.family && !formatStyle.weight && !formatStyle.shape && formatStyle.color) {
    const text = (anchor.spaceBefore ? ' ' : '') + line + (anchor.spaceAfter ? ' ' : '');
    const retained = replacementSourceFont(originalPage, pdf, anchor.family, text);
    if (retained) return retained;
  }
  if (!formatStyle.family && !isStandardPdfFont(previous) && previous !== cjkFace) throw new Error(formattingIssues.family);
  const standard = standardPdfFont(previous, formatStyle);
  const keepCjk = previous === cjkFace && !formatStyle.family && standard === StandardFonts.Helvetica;
  const { font, missing } = await selectPdfTextFont(pdf, [line], signal, base, standard, keepCjk);
  if (missing.length || (font.name !== standard && (font.name !== cjkFace || standard !== StandardFonts.Helvetica))) {
    throw new Error(formattingIssues.glyphs);
  }

  return font;
}

export async function formatSourceText(pdf, { old: line, formatStyle }, anchor, signal, base, { originalPage, recolored, channels }) {
  const previous = fontName(anchor.family);
  const font = recolored ? undefined : await requestedFace(pdf, line, formatStyle, anchor, previous, signal, base, originalPage);
  const size = formatStyle.size || anchor.size;
  const color = channels ? channels.map(channel => channel / 255) : anchor.color;
  const before = { font: previous, size: anchor.size };
  const after = { font: font ? fontName(font.name) : previous, size };
  if (channels) {
    before.color = colorHex(anchor.color);
    after.color = colorHex(color);
  }
  if (after.font === previous && Math.abs(size - anchor.size) < .005 && before.color === after.color) {
    throw new Error(channels ? 'Unchanged' : formattingIssues.unchanged);
  }
  return {
    lines: [line], recolored,
    placements: [{ ...anchor, font, size, color, line }],
    formatting: { before, after, requested: formatStyle },
  };
}

export function verifyFormattedSourceText(runtime, bytes, pdf, choice, plan, glyphs) {
  const { index } = choice;
  const { after } = plan.formatting;
  const [anchor] = plan.placements;
  const frame = displayedPageFrame(pdf.getPage(index));
  const angle = anchor.angle * Math.PI / 180;
  const across = Math.cos(angle), up = Math.sin(angle);
  // A page can display the baseline sideways. Check the saved glyphs along the source text's direction.
  const boxes = glyphs.map(({ x, y, style, bounds }) => {
    const offset = (y - anchor.y) * across - (x - anchor.x) * up;
    if (!bounds?.every(Number.isFinite) || Math.abs(offset) > .08 ||
        fontName(style.family) !== after.font || Math.abs(style.size - after.size) > .01 ||
        (after.color && colorHex(style.color) !== after.color)) {
      throw new Error(formattingIssues.measured);
    }
    return affineBounds(frame.transform, bounds);
  });
  const left = Math.min(...boxes.map(([x]) => x));
  const bottom = Math.min(...boxes.map(([, y]) => y));
  const right = Math.max(...boxes.map(([, , x]) => x));
  const top = Math.max(...boxes.map(([, , , y]) => y));
  const box = [left, bottom, right, top];
  if (left < 0 || bottom < 0 || right > frame.width || top > frame.height) throw new Error(formattingIssues.crop);
  for (const tag of anchor.tag?.boxes ?? []) {
    const [x1, y1, x2, y2] = affineBounds(frame.transform, tag);
    if (left < x1 || bottom < y1 || right > x2 || top > y2) throw new Error(formattingIssues.tags);
  }
  const retained = new Set(choice.retainedReviewMarks);
  const allowsMark = retained.size ? ({ dict, ref }) => dict instanceof PDFDict && ref instanceof PDFRef &&
    ref.generationNumber === 0 && retained.has(ref.objectNumber) && dict.lookup(PDFName.of('Subtype')) === PDFName.of('Highlight') : undefined;
  // In-place color edits leave the verified original glyphs inside this box.
  if (!plan.recolored) assertTextPlacementSpace(runtime, bytes, pdf, index, frame, [box], formattingIssues, allowsMark);

  const screen = { x: left, y: frame.height - top, width: right - left, height: top - bottom };
  return replacementPreviewArea([...choice.lines, { screen }], 1, true);
}
