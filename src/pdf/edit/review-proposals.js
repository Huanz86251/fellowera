import { sliceText } from '@embedpdf/engine-core';
import { annotationKey, buildCommentThreads, pageTransform } from '@embedpdf/engine-core/public';
import { noteIconRect, quadCorners, reviewColor, reviewWritable } from './review.js';
import { replacementCharacterLimit, replacementLineLimit, replacementLines } from './replacement.js';
import { cancellable, reversePdfChanges, uprightBox, uprightRotation } from './session.js';

const subject = 'Suggested replacement';
const namePattern = /^strata-replace-v1-[a-f0-9]{32}-([1-9][0-9]{0,3})$/u;
const tolerance = .3;
export const changedReviewProposal = 'The suggested text or its position has changed. Select the current text to make a new suggestion.';
const closePoint = (a, b) => Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
const sameQuads = (first, second) => first.length === second.length && first.every((quad, index) => {
  const corners = quadCorners(second[index]);
  return quadCorners(quad).every((point, corner) => closePoint(point, corners[corner]));
});

export function reviewProposal(thread) {
  const { root, groupedParts } = thread;
  if (root.subtype !== 'caret' || root.intent !== 'replace') return null;
  const count = Number(namePattern.exec(root.nm)?.[1]);
  if (!(count > 0 && count <= replacementCharacterLimit)) return null;
  const [mark] = groupedParts;
  if (groupedParts.length !== 1 || mark.subtype !== 'strikeout' || mark.intent !== 'strikeout-text-edit' ||
      mark.nm !== root.nm + '-source' || !mark.quadPoints?.length || mark.quadPoints.length > replacementLineLimit) return null;
  const original = mark.contents;
  const replacement = root.contents;
  if (!validProposalText(original, replacement)) return null;
  return { root, mark, count, original, replacement, state: thread.review.lastChange?.state };
}

function validProposalText(original, replacement) {
  return original?.trim() && replacement?.trim() && original !== replacement &&
    original.length <= replacementCharacterLimit && replacement.length <= replacementCharacterLimit &&
    replacement.split('\n').length <= replacementLineLimit &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(original + replacement);
}

export function pendingReviewProposal(proposal) {
  return proposal && (!proposal.state || proposal.state === 'none') &&
    !proposal.root.hidden && !proposal.root.noView && !proposal.mark.hidden && !proposal.mark.noView;
}

export function canDecideReviewProposal(proposal) {
  return pendingReviewProposal(proposal) && reviewWritable(proposal.root) && reviewWritable(proposal.mark);
}

export async function postReviewProposal(doc, page, selection, original, replacement, signal) {
  const lines = replacementLines(page, selection, { visibleOnly: true });
  if (!lines || !validProposalText(original, replacement)) throw new Error('Choose text in one paragraph and enter a different replacement.');
  const handle = doc.page(page.ref);
  const snapshot = await cancellable(handle.text.get(), signal);
  if (sliceText(snapshot, selection).trim() !== original) throw new Error(changedReviewProposal);
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const nm = 'strata-replace-v1-' + token + '-' + selection.count;
  const view = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
  const line = lines.at(-1).screen;
  const size = Math.min(13, view.width, view.height);
  const box = uprightBox({
    x: Math.min(view.width - size, Math.max(0, line.x + line.width - size / 2)),
    y: Math.min(view.height - size, Math.max(0, line.y + line.height - size / 3)), width: size, height: size,
  }, view, page.rotation);
  const color = reviewColor('strikeout');
  const { annotation, meta } = await cancellable(handle.annotations.create({
    subtype: 'caret', intent: 'replace', box, rotation: uprightRotation(page.rotation),
    nm, subject, contents: replacement, color, print: true,
  }), signal);
  const operations = [meta.opId];
  try {
    const part = await cancellable(handle.annotations.create({
      subtype: 'strikeout', intent: 'strikeout-text-edit', quadPoints: selection.segments.map(({ quad }) => quad),
      reply: { to: annotation.ref, type: 'group' }, nm: nm + '-source', subject, contents: original, color, print: true,
    }), signal);
    operations.push(part.meta.opId);
    return { operations, annotation, mark: part.annotation };
  } catch (error) {
    if (!signal.aborted) await reversePdfChanges(doc, operations, signal);
    throw error;
  }
}

// Offsets can move when another range is shortened. Require both the original
// text and all four corners of every segment before considering a new range.
export function matchingOriginalRanges(layout, snapshot, count, original, quadPoints) {
  const first = quadPoints[0];
  const edge = { x: (first.upperLeft.x + first.lowerLeft.x) / 2, y: (first.upperLeft.y + first.lowerLeft.y) / 2 };
  const span = { x: first.upperRight.x - first.upperLeft.x, y: first.upperRight.y - first.upperLeft.y };
  const length = Math.hypot(span.x, span.y);
  if (length < 1) throw new Error(changedReviewProposal);
  const starts = [];
  for (const { rect, glyphs, start } of layout.runs) {
    if (edge.x < rect.x - tolerance || edge.x > rect.x + rect.width + tolerance ||
        edge.y < rect.y - tolerance || edge.y > rect.y + rect.height + tolerance) continue;
    for (let index = 0; index < glyphs.length; index++) {
      if (glyphs[index].empty) continue;
      const quad = layout.charQuad(start + index);
      if (!quad) continue;
      const along = ((quad.upperLeft.x - edge.x) * span.x + (quad.upperLeft.y - edge.y) * span.y) / length;
      if (Math.abs(along) <= tolerance) starts.push(start + index);
    }
  }
  const matches = [];
  for (const start of new Set(starts)) {
    if (start + count > snapshot.charCount || sliceText(snapshot, { start, count }).trim() !== original) continue;
    const segments = layout.segments({ start, count });
    if (sameQuads(segments.map(({ quad }) => quad), quadPoints)) matches.push({ start, count, segments });
  }
  return matches;
}

export function proposalTextChoice(page, layout, snapshot, { count, mark, original, replacement }) {
  const matches = [];
  for (const { start, segments } of matchingOriginalRanges(layout, snapshot, count, original, mark.quadPoints)) {
    const lines = replacementLines(page, { count, segments }, { visibleOnly: true });
    if (lines) matches.push({ index: page.index, start, count, charCount: snapshot.charCount, lines, old: original, replacement, verifyQuote: true });
  }
  if (matches.length !== 1) throw new Error(changedReviewProposal);
  return matches[0];
}

export async function reviewProposalChoice(doc, page, proposal, signal) {
  const handle = doc.page(page.ref);
  const [layout, snapshot] = await Promise.all([
    cancellable(handle.text.layout(), signal), cancellable(handle.text.get(), signal),
  ]);
  return proposalTextChoice(page, layout, snapshot, proposal);
}

export async function decideReviewProposal(doc, index, expected, state, signal) {
  const { pages } = await cancellable(doc.pages.list(), signal);
  const page = pages[index];
  if (!page) throw new Error(changedReviewProposal);
  const { annotations } = await cancellable(doc.page(page.ref).annotations.list(), signal);
  const matches = buildCommentThreads(annotations).filter(({ root }) => root.nm === expected.root.nm);
  const proposal = matches.length === 1 && reviewProposal(matches[0]);
  if (!canDecideReviewProposal(proposal) || expected.original !== proposal.original ||
      expected.replacement !== proposal.replacement || !sameQuads(expected.mark.quadPoints, proposal.mark.quadPoints)) {
    throw new Error(changedReviewProposal);
  }
  const { root, mark } = proposal;
  const patch = { noView: true, print: false };
  const result = await cancellable(doc.apply({ ops: [
    { type: 'annotations.update', ref: root.ref, patch, expect: { contents: root.contents, noView: false } },
    { type: 'annotations.update', ref: mark.ref, patch, expect: { contents: mark.contents, noView: false } },
    { type: 'annotations.create', page: page.ref, data: { subtype: 'text', rect: noteIconRect(page, root.rect),
      reply: { to: root.ref }, state, stateModel: 'review', hidden: true, noView: true, print: false } },
  ] }), signal);
  return { ...result, selected: annotationKey(root.ref) };
}
