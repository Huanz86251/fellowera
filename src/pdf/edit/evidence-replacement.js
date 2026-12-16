import { sliceText } from '@embedpdf/engine-core';
import { overlapArea } from '../viewport.js';
import { replacementCharacterLimit, replacementLines } from './replacement.js';
import { quadCorners } from './review.js';
import { cancellable, samePage } from './session.js';

export const evidenceRelocation = 'The selected PDF text needs to be located again.';
const normalize = (text) => text.replace(/\s+/gu, ' ').trim();

function quadBox(quad) {
  const points = quadCorners(quad);
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function sameRegion(captured, lines) {
  const near = (a, b) => overlapArea(a, b) >= Math.min(a.width * a.height, b.width * b.height) * .65;
  const native = lines.map(({ quad }) => quadBox(quad));
  return captured.length > 0 && captured.every((box) => native.some((line) => near(box, line))) &&
    native.every((line) => captured.some((box) => near(box, line)));
}

export async function evidenceReplacementChoice(doc, pages, target, change, signal) {
  const formatStyle = change.type === 'format-text' ? change.style : undefined;
  const page = pages[target.page - 1];
  if (!page || page.ref.objectNumber !== target.ref?.number || !target.quote?.trim() ||
      target.quote.length > replacementCharacterLimit || (!formatStyle && change.text.length > replacementCharacterLimit)) {
    throw new Error(evidenceRelocation);
  }
  const captured = target.rectangles.map(([x, y, right, top]) => ({ x, y, width: right - x, height: top - y }))
    .filter((box) => Object.values(box).every(Number.isFinite) && box.width > 0 && box.height > 0);
  const term = normalize(target.quote);
  const limit = 180;
  const [output, snapshot] = await Promise.all([
    cancellable(doc.search.query({ text: term, from: page.ref, matchCase: true, matchDiacritics: true,
      limit: { pages: 1, matches: limit } }), signal),
    cancellable(doc.page(page.ref).text.get(), signal),
  ]);
  if (output.matches.length >= limit) throw new Error(evidenceRelocation);
  const choices = [];
  for (const match of output.matches) {
    if (!samePage(match.page, page.ref)) continue;
    const old = sliceText(snapshot, match).trim();
    if (normalize(old) !== term) continue;
    const lines = replacementLines(page, match, { visibleOnly: true, allowQuarterTurns: Boolean(formatStyle) });
    if (!lines || !sameRegion(captured, lines)) continue;
    const { start, count } = match;
    choices.push({ index: page.index, start, count, charCount: snapshot.charCount, lines, old,
      replacement: formatStyle ? old : change.text, verifyQuote: true, ...(formatStyle && { formatStyle, keepStyle: true }) });
  }
  if (choices.length !== 1) throw new Error(evidenceRelocation);
  return choices[0];
}
