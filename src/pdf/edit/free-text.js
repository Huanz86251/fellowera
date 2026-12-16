import { pageTransform } from '@embedpdf/engine';
import { EngineError, EngineErrorCode, richTextParagraphsFromPlainText } from '@embedpdf/engine-core';
import { pdfGraphemes } from '../pdf-script-fonts.js';
import { normalizePdfText, wrapPdfText } from '../pdf-text-layout.js';
import { uprightBox } from '../viewport.js';

const pointViewport = { kind: 'scale', scale: 1 };
const padding = 2;

export class FreeTextFitError extends Error {
  constructor(issue, detail) {
    super(issue === 'glyphs' ? 'The PDF font cannot draw every character.' : 'The text box needs more space. Widen it or reduce the font size.');
    this.issue = issue;
    this.detail = detail;
  }
}

export class SharedFreeTextAppearanceError extends Error {
  constructor(workingCopyLimit) {
    super('The annotation appearance could not be updated safely.');
    this.name = 'SharedFreeTextAppearanceError';
    this.workingCopyLimit = workingCopyLimit;
  }
}

export function isSharedFreeTextAppearanceError(error) {
  return error instanceof SharedFreeTextAppearanceError ||
    EngineError.is(error, EngineErrorCode.InvalidArg) && error.details?.field === 'freeTextOwner';
}

export const canFitFreeText = (note) => note.intent !== 'free-text-callout' && (note.rotation ?? 0) % 90 === 0;

function textParagraphs(text, fontFamily, fontSize, richText) {
  const body = { ...richText?.body, size: fontSize };
  return (richText?.paragraphs ?? richTextParagraphsFromPlainText(normalizePdfText(text))).map(({ runs, ...paragraph }) => ({
    ...body, ...paragraph, runs: runs.map((run) => {
      const { style = {} } = run;
      const typeface = style.family != null || style.weight != null || style.italic != null ?
        { family: style.family ?? body.family ?? fontFamily, weight: style.weight ?? body.weight ?? 400, italic: style.italic ?? body.italic ?? false } :
        { fontFamily };
      return { ...body, ...style, text: normalizePdfText(run.text), typeface };
    }),
  }));
}

function lineMetrics(paragraph, resolved) {
  const runs = paragraph.runs.map((run) => {
    const { fonts, leading, advance } = resolved.get(JSON.stringify(run.typeface));
    return { ...run, fonts, advance, leading: leading * run.size };
  });
  const widths = new Map();
  function widthOf(character) {
    if (widths.has(character)) return widths.get(character);
    const point = character.codePointAt(0);
    const width = Math.max(...runs.map(({ fonts, size, letterSpacing = 0, horizontalScale = 1 }) => {
      const font = fonts.find((entry) => !entry || entry.hasGlyphForCodePoint(point));
      const advance = font ? font.glyphForCodePoint(point).advanceWidth / font.unitsPerEm : 1.25;
      return Math.max(0, (advance * size + letterSpacing) * horizontalScale);
    }));
    widths.set(character, width);
    return width;
  }
  const text = runs.map((run) => run.text).join('');
  const face = runs.length === 1 && runs[0];
  const measure = (line) => {
    if (face.advance && !face.letterSpacing && (face.horizontalScale ?? 1) === 1) {
      try { return face.advance(line) * face.size; }
      catch { /* A document-supplied family may cover only part of a cluster. */ }
    }
    return [...line].reduce((sum, char) => sum + widthOf(char), 0);
  };
  const { top = 0, bottom = 0, left = 0, right = 0 } = paragraph.margins ?? {};
  return {
    text,
    horizontal: Math.max(0, left) + Math.max(0, right) + Math.max(0, paragraph.textIndent ?? 0),
    vertical: Math.max(0, top) + Math.max(0, bottom),
    leading: Math.max(paragraph.lineHeight ?? 0, ...runs.map((run) => run.leading), paragraph.size * 1.2),
    widest: pdfGraphemes(text).reduce((max, cluster) => Math.max(max, measure(cluster)), 0),
    measure,
  };
}

// The page-space viewport turns each box into its normal reading orientation at one pixel per point.
export function fitFreeTextBox(page, rect, rotation, paragraphs, border = 0, automatic = false) {
  const turn = (360 - (rotation ?? 0) % 360) % 360;
  const view = pageTransform(page, { rotation: turn, viewport: pointViewport });
  const shape = view.pageToPixels(rect);
  const inset = padding + border * 2;
  if (automatic) {
    const preferred = Math.ceil(Math.max(...paragraphs.map((p) => p.measure(p.text) + p.horizontal + inset + 2)));
    const width = Math.min(shape.width, Math.max(20, preferred));
    shape.x += (shape.width - width) / 2;
    shape.width = width;
    shape.height = 0;
  }
  const width = Math.min(view.width, paragraphs.reduce((max, p) => Math.max(max, p.widest + p.horizontal + inset), shape.width));
  const content = paragraphs.reduce((height, paragraph) => {
    // PDFium uses the full inside width. Padding is included when sizing
    // the preferred box, not deducted again from every wrapped line.
    const room = width - paragraph.horizontal - border * 2;
    if (room < paragraph.widest) throw new FreeTextFitError('space');
    return height + paragraph.vertical + wrapPdfText(paragraph.text, room, paragraph.measure, { wholeWords: true, trimWrapStart: true }).length * paragraph.leading;
  }, inset);
  if (content > view.height) throw new FreeTextFitError('space');
  const height = Math.min(view.height, Math.max(shape.height, Math.ceil(content)));
  return uprightBox({
    x: Math.max(0, Math.min(view.width - width, shape.x)), y: Math.max(0, Math.min(view.height - height, shape.y)), width, height,
  }, view, turn);
}

export function createFreeTextSizer(guard) {
  const programs = new Map();
  async function loadProgram(doc, hash) {
    if (programs.has(hash)) return programs.get(hash);
    if (programs.size >= 8) programs.delete(programs.keys().next().value);
    const attempt = (async () => {
      const program = await guard(doc.fonts.getProgram(hash));
      const leading = Math.max(1.2, (program.ascent - program.descent) / 1000 + .08);
      if (!program.canDownload) return { leading, font: null };
      const { create } = await import('fontkit');
      const bytes = await guard(doc.fonts.downloadProgram(hash));
      return { leading, font: create(bytes), bytes, covers: program.covers };
    })().catch((error) => { programs.delete(hash); throw error; });
    programs.set(hash, attempt);
    return attempt;
  }

  return async (doc, page, rect, { rotation, contents, fontFamily, fontSize, richText, strokeWidth, annotation, automatic }) => {
    const paragraphs = textParagraphs(contents, fontFamily, fontSize, richText);
    const requests = new Map();
    for (const paragraph of paragraphs) {
      for (const { text, typeface } of paragraph.runs) {
        const key = JSON.stringify(typeface);
        const run = requests.get(key);
        if (run) run.text += ' ' + text;
        else requests.set(key, { ...typeface, text });
      }
    }
    const { runs, missingCharacters } = await guard(doc.fonts.resolve({ annotation, runs: [...requests.values()] }));
    if (missingCharacters.some((char) => char.trim())) throw new FreeTextFitError('glyphs', missingCharacters.slice(0, 8).join(' '));
    const fontChoices = new Map(await Promise.all([...requests.keys()].map(async (key, index) => {
      const { program, fallbacks } = runs[index];
      const list = await Promise.all([program, ...fallbacks].filter(Boolean).map((hash) => loadProgram(doc, hash)));
      let advance;
      if (list.length > 1 && list.every(({ bytes }) => bytes)) {
        const { scriptAdvance } = await import('../pdf-script-layout.js');
        advance = scriptAdvance(list.map(({ font, bytes, covers }) => ({ face: font, bytes, covers })));
      }
      return [key, { advance, fonts: list.map((entry) => entry.font), leading: Math.max(1.28, ...list.map((entry) => entry.leading)) }];
    })));
    return fitFreeTextBox(page, rect, rotation, paragraphs.map((paragraph) => lineMetrics(paragraph, fontChoices)), strokeWidth, automatic);
  };
}
