import { prunePdfObjects } from '../pdf-object-graph.js';
import { pageUserUnit } from '../page-objects.js';
import { openPageReview } from '../page-removal-safety.js';
import { isStandardPdfFont, normalizePdfText } from '../pdf-text-layout.js';
import { pdfVersion, saveRewritablePdf } from '../rewritable-pdf.js';
import { fitSelectedLines, prepareTextRewriteSource, replacementFonts } from './replacement-file.js';
import { reflowBatchMatches } from './batch-reflow.js';
import { replacementSourceFont, replacementTypefaceChanges } from './replacement-source-font.js';
import { placeReplacementText, withReplacementOrder } from './replacement-order.js';
import { sourceClipResolver } from './replacement-source-clip.js';
import { reviewReplacementTags } from './tagged-text.js';
import { batchReplacementLimit, replacementCapitalization, replacementLineLimit } from './replacement.js';
import { removeNativeTextBatch, verifyReplacementBatch } from './native-text-edit.js';

export async function buildBatchReplacement(runtime, bytes, { groups, replacement, base, preserveCapitalization = false }, signal = new AbortController().signal) {
  const text = normalizePdfText(replacement).trim();
  const count = groups.reduce((total, { choices }) => total + choices.length, 0);
  // Limit the number of matches. fitSelectedLines checks the full wording at each location.
  if (!count || count > batchReplacementLimit || text.includes('\n')) {
    throw new Error('Use one line of replacement text and review a smaller set of matches.');
  }
  const source = await openPageReview(bytes);
  if (source.status !== 'ready') return { status: source.status };
  const originals = source.pdf.getPages();
  const tags = reviewReplacementTags(source.pdf);
  const version = pdfVersion(source.pdf);
  const units = originals.map(pageUserUnit);
  if (new Set(groups.map(({ index }) => index)).size !== groups.length || groups.some(({ index, choices }) =>
    !originals[index] || !choices.length || choices.some(({ lines, old }) => !lines.length || lines.length > replacementLineLimit || !old.trim()))) {
    throw new Error('The text selection changed. Select it again.');
  }
  const reviewed = groups.map(({ index, choices }) => ({ index,
    choices: choices.map((choice) => ({ ...choice, verifyQuote: true, keepStyle: true,
      wording: replacementCapitalization(choice.old, text, preserveCapitalization) })),
  }));
  const input = await prepareTextRewriteSource(bytes, source.pdf, signal);
  const selected = text ? reflowBatchMatches(runtime, input.bytes, reviewed, originals) : reviewed;
  return withReplacementOrder(async (keepOrder) => {
    const cleared = removeNativeTextBatch(runtime, input.bytes, selected, keepOrder && Boolean(text), keepOrder ? tags?.forPage : undefined,
      text && ((index) => sourceClipResolver(originals[index])));
    if (cleared.problems) return { status: 'review', problems: cleared.problems };
    signal.throwIfAborted();
    const erased = await openPageReview(cleared.bytes);
    if (erased.status !== 'ready' || !input.verify(erased.pdf) ||
        erased.pdf.getPages().some((page, index) => pageUserUnit(page) !== units[index])) {
      throw new Error('This edit would alter the page geometry or annotations.');
    }
    const { pdf } = erased;
    const fallback = replacementFonts(pdf, [...new Set(selected.flatMap(({ choices }) =>
      choices.map(({ wording }) => wording)))].join(''), signal, base);
    const changes = new Map();
    const problems = [];
    let reduced = 0;
    for (const { index, choices } of selected) {
      const edit = cleared.pages.get(index);
      edit.placements = [];
      if (!text) continue;
      for (const [position, choice] of choices.entries()) {
        try {
          const anchors = edit.anchors[position];
          const fontFor = (family) => {
            if (keepOrder && anchors.length === 1 && !anchors[0].spaceBefore && !anchors[0].spaceAfter && !isStandardPdfFont(family)) {
              const original = replacementSourceFont(originals[index], pdf, family, choice.wording);
              if (original) return original;
            }
            return fallback(family);
          };
          const plan = await fitSelectedLines(choice.wording, anchors, fontFor);
          if (plan.reduced) reduced += 1;
          edit.placements.push(...plan.placements.map((placement) => ({ ...placement, id: choice.id })));
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          problems.push({ index, id: choice.id, message: error.message });
        }
        signal.throwIfAborted();
      }
    }
    if (problems.length) return { status: 'review', problems };
    let readingOrder = true;
    const tagged = [];
    for (const [index, edit] of cleared.pages) {
      if (edit.tagged) tagged.push(index);
      if ((text || edit.tagged) && !placeReplacementText(pdf.getPage(index), edit.order, edit.placements, originals[index])) readingOrder = false;
      replacementTypefaceChanges(changes, originals[index], edit.placements);
    }
    if ([...cleared.pages.values()].some(({ placements }) => placements.some((placement) => placement.retainsSourceFont))) await pdf.flush();
    if (keepOrder && (text || tagged.length)) prunePdfObjects(pdf.context);
    const output = await saveRewritablePdf(pdf, { minimumVersion: version });
    signal.throwIfAborted();
    const verification = verifyReplacementBatch(runtime, output, cleared.pages);
    if (verification.length) return { status: 'review', problems: verification };
    if (tagged.length) await tags.verify(output, tagged);
    return { status: 'ready', bytes: output, count, reduced, readingOrder, typefaces: changes.size ? [...changes] : undefined, tagged: Boolean(tagged.length) };
  }, signal);
}
