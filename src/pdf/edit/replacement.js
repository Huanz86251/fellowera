import { pageTransform, pdfQuadOf } from '@embedpdf/engine-core/public';

export const replacementCharacterLimit = 1200;
export const replacementLineLimit = 8;
export const paragraphCharacterLimit = 4000;
export const paragraphLineLimit = 24;
export const batchReplacementLimit = 500;

export function replacementCapitalization(original, text, preserve) {
  if (!preserve || !text || !/^\p{L}+$/u.test(original)) return text;
  if (original.toUpperCase() === original && original.toLowerCase() !== original) return text.toUpperCase();
  const [first, ...rest] = original;
  if (first === first.toUpperCase() && first !== first.toLowerCase() && rest.join('') === rest.join('').toLowerCase()) {
    const [head, ...tail] = text;
    return head.toUpperCase() + tail.join('');
  }
  return text;
}

export function replacementPreviewArea(lines, unit = 1, surroundings = false) {
  const spans = lines.map(({ screen }) => screen);
  const x = Math.max(0, Math.min(...spans.map((span) => span.x)) * unit - (surroundings ? 168 : 25));
  const y = Math.max(0, Math.min(...spans.map((span) => span.y)) * unit - (surroundings ? 30 : 24));
  const right = Math.max(...spans.map((span) => span.x + span.width)) * unit;
  const bottom = Math.max(...spans.map((span) => span.y + span.height)) * unit;
  return { x, y, width: Math.max(surroundings ? 242 : 150, right + 34 - x), height: Math.max(70, bottom + 29 - y) };
}

function quarterTurnedLine(view, quad) {
  const { upperLeft, upperRight, lowerLeft, lowerRight } = quad;
  const [start, end, lower, far] = [upperLeft, upperRight, lowerLeft, lowerRight].map(view.pageToPixels);
  const alongX = end.x - start.x, alongY = end.y - start.y;
  const downX = lower.x - start.x, downY = lower.y - start.y;
  const length = Math.hypot(alongX, alongY), height = Math.hypot(downX, downY);
  if (length <= 1 || height <= 2 || Math.min(Math.abs(alongX), Math.abs(alongY)) > .25 ||
      Math.abs(alongX * downX + alongY * downY) / length > .25 || alongX * downY - alongY * downX <= 0) return null;
  const corners = [start, end, lower, far];
  const x = Math.min(...corners.map((point) => point.x));
  const y = Math.min(...corners.map((point) => point.y));
  const right = Math.max(...corners.map((point) => point.x));
  const bottom = Math.max(...corners.map((point) => point.y));
  if (x < -.3 || y < -.3 || right > view.width + .3 || bottom > view.height + .3) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function replacementLines(page, selection, {
  visibleOnly = false, paragraph = false, allowUserUnit = paragraph, allowQuarterTurns = false,
} = {}) {
  let segments = selection?.segments ?? [];
  const characterLimit = paragraph ? paragraphCharacterLimit : replacementCharacterLimit;
  if (!segments.length || segments.length > replacementLineLimit ||
      (selection.ranges?.reduce((sum, range) => sum + range.count, 0) ?? selection.count) > characterLimit ||
      (!allowUserUnit && page.userUnit !== 1)) return null;
  const view = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
  if (allowQuarterTurns && segments.length === 1) {
    const [{ quad, advance }] = segments;
    const screen = advance === 1 && quarterTurnedLine(view, quad);
    return screen ? [{ screen, quad: pdfQuadOf(quad, page.pdfCropBox) }] : null;
  }
  // An overprinted vowel can have a much shorter box than its base.
  // Join fragments that occupy a single horizontal row, but never columns.
  if (!visibleOnly && !paragraph && !page.rotation && segments.length > 1 &&
      segments.every(({ rect, quad, advance }) => rect && advance === 1 &&
        Math.abs(quad.upperLeft.y - quad.upperRight.y) < .25 && Math.abs(quad.upperLeft.x - quad.lowerLeft.x) < .25)) {
    const boxes = segments.map(({ rect }) => rect).sort((a, b) => a.x - b.x);
    const top = Math.min(...boxes.map(box => box.y)), left = boxes[0].x;
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const height = Math.max(...boxes.map(box => box.height));
    if (bottom - top <= height * 1.15 && boxes.every((box, i) =>
      !i || box.x <= boxes[i - 1].x + boxes[i - 1].width + height * .85)) {
      segments = [{ advance: 1, quad: { upperLeft: { x: left, y: top }, upperRight: { x: right, y: top },
        lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom } } }];
    }
  }
  let previous;
  const lines = [];
  for (const { quad, advance } of segments) {
    const start = view.pageToPixels(quad.upperLeft);
    const end = view.pageToPixels(quad.upperRight);
    const lower = view.pageToPixels(quad.lowerLeft);
    const width = end.x - start.x;
    const height = lower.y - start.y;
    const rtl = advance === -1 && segments.length === 1 && !paragraph && !visibleOnly;
    if ((!rtl && advance !== 1) || width <= 1 || height <= 2 || Math.abs(end.y - start.y) > .25 || Math.abs(lower.x - start.x) > .25) return null;
    if (visibleOnly && (start.x < -.3 || start.y < -.3 || end.x > view.width + .3 || lower.y > view.height + .3)) return null;
    const current = { x: start.x, y: start.y, width, height };
    if (previous) {
      const gap = start.y - previous.y;
      const separation = Math.max(start.x - previous.x - previous.width, previous.x - end.x, 0);
      const wrapped = selection.snippet && !paragraph && !visibleOnly &&
        previous.x + previous.width > view.width * .75 && start.x < view.width * .25;
      if (gap < Math.min(height, previous.height) * .4 || gap > Math.max(height, previous.height) * 2.5 ||
          separation > height && !wrapped) return null;
    }
    lines.push({ screen: current, quad: pdfQuadOf(quad, page.pdfCropBox), ...(rtl && { rtl }) });
    previous = current;
  }
  return lines;
}
