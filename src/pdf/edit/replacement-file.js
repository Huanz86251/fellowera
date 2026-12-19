import { PDFName } from 'pdf-lib';
import { pdfPageShape } from '../annotation-appearance.js';
import { mayHaveHybridIndex, prepareHybridWorkingCopy } from '../hybrid-working-copy.js';
import { extractedPageDestinations } from '../page-extract-links.js';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { cjkLanguage, embedPdfSubset, readSerifFont, replacementSongFont } from '../font.js';
import { createScriptText, pdfFontPlan, requiresScriptLayout } from '../pdf-script-fonts.js';
import { pageUserUnit } from '../page-objects.js';
import { openPageReview } from '../page-removal-safety.js';
import { isStandardPdfFont, normalizePdfText, pdfFontForText, standardPdfFont, wrapPdfText } from '../pdf-text-layout.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from '../rewritable-pdf.js';
import { annotationEntries, tagValue } from '../tagged-page-objects.js';
import { isolateMarkedLineEdit, removeNativeText, ReplacementOrderUnavailable, verifyReplacement } from './native-text-edit.js';
import { placeReplacementText, withReplacementOrder } from './replacement-order.js';
import { replacementSourceFont, replacementTypefaceChanges } from './replacement-source-font.js';
import { replacePositionedGlyphs, sourceClipResolver } from './replacement-source-clip.js';
import { reviewReplacementTags } from './tagged-text.js';
import { extendTextLine, openLineWidth, verifyExpandedLine } from './line-reflow.js';
import { reflowParagraph } from './paragraph-reflow.js';
import { formatSourceText, formattingIssues, sourceTextColor, verifyFormattedSourceText } from './format-source-text.js';
import { paragraphCharacterLimit, paragraphLineLimit, replacementCharacterLimit, replacementLineLimit } from './replacement.js';

// Standard-font pair kerning is included by pdf-lib's string measurement,
// but a Tj operator advances one encoded glyph at a time. Keep the same
// advance for the fit decision and the post-save glyph check.
function replacementMeasure(font) {
  if (!isStandardPdfFont(font.name)) return (line, size) => font.widthOfTextAtSize(line, size);
  const units = new Map();
  return (line, size) => {
    let total = 0;
    for (const char of line) {
      if (!units.has(char)) units.set(char, font.widthOfTextAtSize(char, 1000));
      total += units.get(char);
    }
    return total * size / 1000;
  };
}

function linePlan(text, anchors, fonts) {
  const measure = fonts.map(replacementMeasure);
  const at = (row) => Math.min(row, anchors.length - 1);
  for (let percent = 100; percent >= 90; percent -= 2.5) {
    const sizes = anchors.map(({ size }) => Math.max(Math.min(8, size), size * percent / 100));
    const width = (line, row) => measure[at(row)](line, sizes[at(row)]);
    // A single available line cannot wrap. Measure it once at this size,
    // even when a long pasted word would break into hundreds of lines.
    const lines = anchors.length === 1 && !text.includes('\n') ? [text.trimEnd()] :
      wrapPdfText(text, (row) => anchors[at(row)].width, width);
    if (lines.length > anchors.length) continue;
    const advances = lines.map(width);
    if (advances.every((advance, row) => advance <= anchors[row].width + .01)) {
      return { lines, sizes, advances, reduced: sizes.some((size, index) => size < anchors[index].size - .01) };
    }
  }
  throw new Error('The new text does not fit these lines. Shorten it or select more of this paragraph.');
}

const songFamily = /^(?:STSong|Songti|SimSun|NSimSun|MSung|MingLiU|PMingLiU|Batang|Myeongjo|KozMin|Mincho|NotoSerif(?:KR|TC|HK|JP)|FellowEraTemplateSong|NotoSerifCJK|SourceHanSerif|宋体|細明體)/iu;
const sourceFamily = (family) => family.replace(/^[A-Z]{6}\+/u, '').replace(/-\d+$/u, '');

export function replacementFonts(pdf, text, signal, base) {
  const standards = new Map();
  const han = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(text);
  const script = requiresScriptLayout([text]);
  const songs = new Map();
  let unicode, serif, shaped;
  return async (family) => {
    if (script) {
      if (shaped) return shaped;
      const options = { serif: /^NotoSerif/u.test(sourceFamily(family)) };
      const layout = await createScriptText(pdf, [text], signal, base, options);
      const name = pdfFontPlan(text, { embedded: true, preferSerif: options.serif }).files.map((file) =>
        file.replace(/\.[ot]tf$/u, '')).join(', ');
      shaped = { ...layout, name, heightAtSize: (size, { descender = true } = {}) =>
        size * (layout.ascent + (descender ? layout.descent : 0)) };
      return shaped;
    }
    if (han && songFamily.test(sourceFamily(family)) && !/bold|heavy|italic|oblique/iu.test(family)) {
      const language = cjkLanguage(text, family);
      if (!songs.has(language)) songs.set(language, replacementSongFont(pdf, text, signal, base, language));
      const face = await songs.get(language);
      if (face) return face;
    }
    if (!han && /^NotoSerif(?:-Regular)?$/u.test(sourceFamily(family)) && base) {
      serif ??= embedPdfSubset(pdf, readSerifFont(signal, base), signal);
      const face = await serif;
      const coverage = new Set(face.getCharacterSet());
      if ([...text].every((char) => char === '\n' || coverage.has(char.codePointAt(0)))) return face;
    }
    if (unicode) return unicode;
    const standard = standardPdfFont(family);
    if (!standards.has(standard)) {
      const font = await pdfFontForText(pdf, [text], signal, base, 'replacement text', standard);
      if (font.name !== standard) unicode = font;
      else standards.set(standard, font);
      return font;
    }
    return standards.get(standard);
  };
}

export async function fitSelectedLines(text, anchors, fontFor) {
  const fonts = [];
  for (const { family } of anchors) fonts.push(await fontFor(family));
  const { lines, sizes, advances, reduced } = linePlan(text, anchors, fonts);
  const placements = lines.flatMap((line, row) => line ? [{ ...anchors[row], line, advance: advances[row], size: sizes[row], font: fonts[row] }] : []);
  return { placements, lines, reduced };
}

function linkShape(pdf) {
  const link = PDFName.of('Link');
  const goTo = PDFName.of('GoTo');
  const pages = pdf.getPages();
  const resolve = extractedPageDestinations(pdf, pdf, pages.map((_, index) => index + 1));
  return JSON.stringify(pages.map((page) => annotationEntries(page)
    .filter(({ dict }) => tagValue(dict, 'Subtype') === link)
    .map(({ dict, key }) => {
      const action = tagValue(dict, 'A');
      const kind = tagValue(action, 'S');
      const direct = tagValue(dict, 'Dest');
      const operand = tagValue(action, 'D');
      const target = resolve(direct ?? (kind === goTo ? operand : undefined));
      const destination = target && [target.pageNumber, ...target.view.slice(1).map(String)];
      return [key, direct?.toString(), kind?.toString(), operand?.toString(), destination];
    })));
}

// PDFium serializes page box coordinates at single precision. Restore the
// original decimals only when every coordinate has the same native value.
// All other geometry and annotation changes must still fail verification.
function preservePageBoxes(source, result) {
  if (source.getPageCount() !== result.getPageCount()) return;
  for (const [index, page] of result.getPages().entries()) {
    for (const [get, set] of [['getMediaBox', 'setMediaBox'], ['getCropBox', 'setCropBox']]) {
      const original = source.getPage(index)[get](), next = page[get]();
      const corners = ({ x, y, width, height }) => [x, y, x + width, y + height];
      const before = corners(original), after = corners(next);
      if (before.some((value, i) => value !== after[i]) &&
          before.every((value, i) => Math.fround(value) === Math.fround(after[i]))) {
        page[set](original.x, original.y, original.width, original.height);
      }
    }
  }
}

export async function prepareTextRewriteSource(bytes, pdf, signal) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const geometry = pdfPageShape(pdf);
  const hybrid = mayHaveHybridIndex(data);
  const links = hybrid ? linkShape(pdf) : null;
  const indexed = hybrid ? await prepareHybridWorkingCopy(data, undefined, signal) : null;
  return { bytes: indexed ?? bytes, verify: (result) => {
    if (pdfPageShape(result) !== geometry) {
      preservePageBoxes(pdf, result);
      if (pdfPageShape(result) !== geometry) return false;
    }
    return links === null || linkShape(result) === links;
  } };
}

export async function buildReplacement(runtime, bytes, { choice, replacement, base }, signal = new AbortController().signal) {
  const formatting = Boolean(choice.formatStyle);
  const channels = sourceTextColor(choice.formatStyle);
  const colorOnly = channels && Object.keys(choice.formatStyle).length === 1 ? channels : undefined;
  let text = formatting ? choice.old : normalizePdfText(replacement).trim();
  const paragraph = choice.paragraph;
  if (formatting && (paragraph || !text || /[\r\n]/u.test(text) || choice.lines.length !== 1)) throw new Error(formattingIssues.lines);
  const charLimit = paragraph ? paragraphCharacterLimit : replacementCharacterLimit;
  const lineLimit = paragraph ? paragraphLineLimit : replacementLineLimit;
  if (text.length > charLimit || text.split('\n').length > lineLimit) throw new Error('Choose fewer lines or enter less text for one edit.');
  if (paragraph && (!Number.isFinite(paragraph.width) || paragraph.width < 55 || paragraph.width > 100 ||
      !['source', 'left', 'center', 'right'].includes(paragraph.alignment) || !choice.lines.length || choice.lines.length > lineLimit ||
      choice.lines.some(({ range }) => !Number.isInteger(range?.start) || range.start < 0 ||
        !Number.isInteger(range.count) || range.count < 1 || range.start + range.count > choice.charCount))) {
    throw new Error('The text selection changed. Select it again.');
  }
  const source = await (paragraph ? openPageReview(bytes) : loadRewritablePdf(bytes));
  if (source.status !== 'ready') return { status: source.status };
  const input = await prepareTextRewriteSource(bytes, source.pdf, signal);
  const tags = reviewReplacementTags(source.pdf);
  const portion = isolateMarkedLineEdit(runtime, input.bytes, choice, text);
  if (portion) ({ choice, text } = portion);
  return withReplacementOrder(async (keepOrder) => {
    if (formatting && !keepOrder) throw new Error(formattingIssues.order);
    const cleared = removeNativeText(runtime, input.bytes, choice, keepOrder && Boolean(text), keepOrder ? tags?.forPage : undefined,
      text && ((index) => sourceClipResolver(source.pdf.getPage(index))), colorOnly);
    signal.throwIfAborted();
    const erased = await loadRewritablePdf(cleared.bytes);
    if (erased.status !== 'ready' || !input.verify(erased.pdf)) throw new Error('This edit would alter the page geometry or annotations.');
    const { pdf } = erased;
    const page = pdf.getPage(choice.index);
    if (paragraph && pageUserUnit(page) !== pageUserUnit(source.pdf.getPage(choice.index))) {
      throw new Error('This edit would alter the page geometry or annotations.');
    }
    if (!text && !cleared.tagged) return { status: 'ready', bytes: cleared.bytes, count: 0, reduced: false };
    const { anchors } = cleared;
    const fallback = replacementFonts(pdf, text, signal, base);
    const originalPage = source.pdf.getPage(choice.index);
    const fontFor = (family) => {
      if (keepOrder && !formatting && !paragraph && anchors.length === 1 && !anchors[0].spaceAfter && !anchors[0].spaceBefore &&
          !isStandardPdfFont(family)) {
        const original = replacementSourceFont(originalPage, pdf, family, text + (portion ? choice.old : ''));
        if (original) return original;
      }
      return fallback(family);
    };
    const anchor = anchors[0];
    if (choice.expanded) {
      if (anchor.tag || page.getRotation().angle % 360) throw new Error('Choose text within one paragraph or column.');
      anchor.width = openLineWidth(page, anchor) + (choice.extra ?? 0);
    } else if (text && !formatting && !paragraph && !portion && choice.old && anchors.length === 1 &&
        !text.includes('\n') && !anchor.tag && !page.getRotation().angle &&
        replacementMeasure(await fontFor(anchor.family))(text, anchor.size) > anchor.width + .01) {
      const extension = extendTextLine(runtime, input.bytes, choice, anchor);
      if (extension) {
        try {
          return await buildReplacement(runtime, bytes, { choice: extension.choice, replacement: text + extension.suffix, base }, signal);
        } catch {
          // Leave the suffix untouched if its content or position cannot be
          // verified, then try the original selection at a readable size.
          signal.throwIfAborted();
        }
      }
    }
    // If the suffix must remain fixed, a word may borrow a fraction
    // of an existing word space. Keep a visible gap before the next word.
    if (!formatting && !paragraph && anchors.length === 1 && !choice.expanded && anchor.trailingSpace) {
      anchor.width += Math.max(0, anchor.trailingSpace - anchor.size * .055);
    }
    const shared = paragraph && text ? await fontFor(anchors[0].family) : null;
    const plan = !text ? { lines: [], placements: [] } : paragraph ?
      reflowParagraph(runtime, cleared.bytes, pdf, choice.index, anchors, text, shared, paragraph) : formatting ?
        await formatSourceText(pdf, choice, anchor, signal, base, { originalPage, recolored: cleared.recolored, channels }) :
        await fitSelectedLines(text, anchors, fontFor);
    const placements = paragraph ? plan.placements.map((line) => ({ ...line, order: anchors[0].order })) : plan.placements;
    if (!cleared.recolored && anchor.rtl && placements.length) {
      const borrow = choice.extra ? Math.max(0, placements[0].advance - (anchor.width - choice.extra)) : 0;
      placements[0].x = choice.lines[0].quad.upperRight.x - placements[0].advance + borrow;
    }
    const direct = portion && !plan.reduced && placements.length === 1 &&
      replacePositionedGlyphs(originalPage, portion.glyphs, placements[0].font, text);
    const readingOrder = cleared.recolored || direct || placeReplacementText(page, cleared.order, placements, originalPage);
    if (formatting && !readingOrder) throw new Error(formattingIssues.order);
    // Materialize a measured but unused fallback before dropping unreferenced resources.
    if (placements.some((placement) => placement.retainsSourceFont)) await pdf.flush();
    const prepared = direct ? source.pdf : pdf;
    if (cleared.order) prunePdfObjects(prepared.context);
    const output = await saveRewritablePdf(prepared, { minimumVersion: pdfVersion(source.pdf) });
    signal.throwIfAborted();
    let glyphs;
    try {
      glyphs = verifyReplacement(runtime, output, choice.index, cleared.survivors, plan.lines.join('\n'), { measure: formatting });
    } catch (issue) {
      // Interleaving a replacement with existing Khmer marks can cause
      // PDFium to extract the same ActualText twice. Retry in an isolated
      // stream, with the same checks on every new and retained character.
      if (keepOrder && choice.expanded && /\p{Script=Khmer}/u.test(choice.old) &&
          issue.message === 'The new text could not be verified after saving.') throw new ReplacementOrderUnavailable();
      throw issue;
    }
    if (cleared.tagged) await tags.verify(output, [choice.index]);
    const layout = formatting ? { formatting: plan.formatting,
      region: verifyFormattedSourceText(runtime, cleared.bytes, pdf, choice, plan, glyphs) } : paragraph && text ? { region: plan.region, size: anchors[0].size * pageUserUnit(page),
      substituted: anchors[0].family.replace(/^[A-Z]{6}\+/u, '') !== shared.name } : { reduced: plan.reduced };
    if (!formatting && !paragraph) {
      if (choice.expanded) layout.region = verifyExpandedLine(runtime, cleared.bytes, pdf, choice.index, placements[0]);
      if (plan.reduced && placements.length) layout.sizes = [anchor.size, placements[0].size];
      const changes = new Map();
      replacementTypefaceChanges(changes, originalPage, placements);
      if (changes.size) layout.typefaces = [...changes];
    }
    return { status: 'ready', bytes: output, count: plan.lines.length, readingOrder, tagged: cleared.tagged, ...layout };
  }, signal);
}
